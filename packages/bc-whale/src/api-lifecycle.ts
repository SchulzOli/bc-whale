import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { resolveAltool, runAltool } from "./altool.js";
import { provisionAnalyzers, resolveAnalyzers } from "./analyzers.js";
import { type Ctx, connectionFor, open } from "./api-context.js";
import { type BuildOptions, type BuildResult, build, type Diagnostic, readDiagnostics, summarizeBuild, writeWorkspace } from "./build.js";
import { cloud } from "./cloud.js";
import { workDir } from "./config.js";
import { installedVersionWarnings, type PublishOptions, publish, runTests, type TargetState, type TestOptions } from "./deploy.js";
import * as dockerOps from "./docker.js";
import { check as checkInputs } from "./loop.js";
import { selectProjects } from "./repo.js";
import { downloadSymbols, packageCacheDir } from "./symbols.js";
import type { Connection } from "./targets.js";
import { createTestBudget } from "./test-control.js";
import { updateVersions, type VersionOptions, writeLaunchConfigs } from "./workspace.js";

export async function symbols(ctx: Ctx & { projects?: string[]; target?: string; fromTarget?: boolean; force?: boolean; copyToProjects?: boolean }) {
  const { repo, cfg, log } = open(ctx);
  const connection = ctx.fromTarget ? (await connectionFor(ctx, ctx.target)).connection : undefined;
  return downloadSymbols(repo, cfg, { projects: ctx.projects, connection, force: ctx.force, copyToProjects: ctx.copyToProjects, log });
}

export async function compile(ctx: Ctx & BuildOptions) {
  const { repo, cfg, log } = open(ctx);
  return build(repo, cfg, { ...ctx, log });
}

export async function check(ctx: Ctx & BuildOptions & { force?: boolean }) {
  const { repo, cfg, log } = open(ctx);
  return checkInputs(repo, cfg, { ...ctx, log });
}

export async function diagnostics(ctx: Ctx & { runId?: string; offset?: number; limit?: number; severity?: Diagnostic["severity"]; project?: string }) {
  return readDiagnostics(open(ctx).repo, ctx);
}

export async function analyzers(ctx: Ctx & { source?: string }) {
  const { repo, cfg } = open(ctx);
  const prepared = ctx.source ? provisionAnalyzers(repo, resolve(ctx.source)) : undefined;
  return { ...resolveAnalyzers(repo, cfg, dirname((await resolveAltool()).path)), prepared };
}

export async function deploy(ctx: Ctx & PublishOptions & { target?: string; withDeps?: boolean }) {
  const { repo, connection, log } = await connectionFor(ctx, ctx.target);
  const depsResult = ctx.withDeps ? await publishDepsFolder(ctx) : undefined;
  if (depsResult && !depsResult.succeeded) return { succeeded: false, target: connection.summary, apps: [], deps: depsResult };
  const r = await publish(repo, connection, { ...ctx, log, targetState: await targetState(connection, log) });
  return depsResult ? { ...r, deps: depsResult } : r;
}

/** BC version and app inventory of a local container target; undefined (no preflight) for other targets or on failure. */
async function targetState(connection: Connection, log: (line: string) => void): Promise<TargetState | undefined> {
  if (!connection.container) return undefined;
  try {
    return { bcVersion: connection.container.bcVersion, installed: await dockerOps.listInstalledApps(connection.container.name) };
  } catch (e) {
    log(`Preflight inventory unavailable (${e instanceof Error ? e.message : String(e)}); checking the BC version only.`);
    return { bcVersion: connection.container.bcVersion };
  }
}

export async function test(ctx: Ctx & TestOptions & { target?: string; build?: "incremental" | "fresh" | "skip" }) {
  const budget = createTestBudget(ctx.timeoutMs, ctx.signal);
  const deadlineSignal = AbortSignal.timeout(budget.remaining());
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadlineSignal]) : deadlineSignal;
  const { repo, cfg, log } = open(ctx);
  const selected = selectProjects(repo, ctx.projects, { testsOnly: true });
  if (!selected.length) return { succeeded: false, phase: "build", message: "No test apps selected; nothing was run.", projects: [] };
  budget.remaining();
  const mode = ctx.build ?? "incremental";
  let gate: ReturnType<typeof summarizeBuild> | { succeeded: boolean; skipped: string } | undefined;
  if (mode === "skip") gate = { succeeded: true, skipped: "Compile gate skipped on request; tests run the installed server version." };
  else {
    const buildOptions = {
      projects: selected.map((p) => p.app.id),
      includeDependencies: true,
      failOn: "error" as const,
      autoSymbols: false,
      timeoutMs: budget.remaining(),
      signal,
      log,
    };
    let checked: Awaited<ReturnType<typeof checkInputs>> | undefined;
    if (mode === "incremental") {
      log("Test preflight: incremental compile gate (unchanged sources reuse the last successful check); no publish.");
      try {
        checked = await checkInputs(repo, cfg, buildOptions);
      } catch (e) {
        log(`Incremental check unavailable (${e instanceof Error ? e.message : String(e)}); compiling fresh.`);
      }
    } else log("Test preflight: fresh compile of selected test apps and dependencies; no publish.");
    if (checked && !checked.build) gate = { succeeded: checked.succeeded, skipped: "Sources unchanged since the last successful check; compile skipped." };
    else {
      const compiled = checked?.build ?? (await build(repo, cfg, buildOptions));
      // Judge the compiled apps like a fresh build; an unstable check only means the result is not cached.
      gate = summarizeBuild(compiled);
    }
  }
  if (!gate.succeeded || budget.cancelled() || budget.timedOut()) {
    return {
      succeeded: false,
      phase: "build",
      build: gate,
      projects: [],
      timedOut: ("timedOut" in gate && gate.timedOut) || budget.timedOut(),
      cancelled: budget.cancelled(),
      message:
        "Test preflight failed, cancelled or timed out. No tests or publish were started. Resolve diagnostics first; download missing symbols separately.",
    };
  }
  budget.remaining();
  const { connection } = await connectionFor(ctx, ctx.target);
  const state = await targetState(connection, log);
  const versionWarnings = state?.installed
    ? installedVersionWarnings(
        selectProjects(
          repo,
          selected.map((p) => p.app.id),
          { includeDependencies: true },
        ),
        state.installed,
      )
    : [];
  for (const w of versionWarnings) log(`Warning: ${w}`);
  const result = await runTests(repo, connection, { ...ctx, log, signal, deadlineAt: budget.deadline });
  return {
    ...result,
    ...(versionWarnings.length ? { versionWarnings } : {}),
    build: gate,
    deploymentNote: "The compile gate does not publish. Tests execute the installed server version; use cycle build,publish,test for source corrections.",
  };
}

/** Install missing external dependencies (and the test toolkit) on the target. */
export async function deps(ctx: Ctx & { target?: string; projects?: string[]; testToolkit?: boolean; apps?: string[] }) {
  const { repo, log, target, name } = await connectionFor(ctx, ctx.target);
  const projects = selectProjects(repo, ctx.projects);
  const external = new Map<string, { id: string; name: string; publisher: string; version: string }>();
  for (const p of projects) for (const d of p.externalDependencies) external.set(d.id || d.name, d);
  const wantToolkit = ctx.testToolkit ?? projects.some((p) => p.isTest);
  if (target.type === "docker") {
    const names = new Set<string>(ctx.apps ?? []);
    for (const d of external.values()) if (d.publisher === "Microsoft") names.add(d.name);
    if (wantToolkit) for (const n of dockerOps.TEST_TOOLKIT_APPS) names.add(n);
    const nonMicrosoft = [...external.values()].filter((d) => d.publisher !== "Microsoft").map((d) => `${d.publisher} ${d.name} ${d.version}`);
    const r = await dockerOps.installArtifactApps(target.container, [...names], log);
    return {
      target: name,
      ...r,
      succeeded: r.failed.length === 0,
      notInArtifact: nonMicrosoft.length ? nonMicrosoft : undefined,
      hint: nonMicrosoft.length
        ? "Non-Microsoft dependencies are not part of the BC artifact. Provide runtime .app files in .bc-whale/deps (published automatically by 'bc-whale publish --with-deps') or publish them manually."
        : undefined,
    };
  }
  if (target.type === "cloud") {
    const installed: any[] = await cloud.listApps(target.environmentName, { tenant: target.tenant });
    const have = new Set(installed.filter((a) => a.state === "Installed").map((a) => String(a.id).toLowerCase()));
    const results: any[] = [];
    for (const d of external.values()) {
      if (!d.id || have.has(d.id) || d.publisher === "Microsoft") continue;
      try {
        const r = await cloud.installApp(target.environmentName, d.id, { tenant: target.tenant });
        results.push({ app: `${d.publisher} ${d.name}`, scheduled: true, operation: r?.id });
      } catch (e: any) {
        results.push({ app: `${d.publisher} ${d.name}`, scheduled: false, error: e.message });
      }
    }
    return {
      succeeded: results.every((r) => r.scheduled),
      target: name,
      results,
      note: `Installs are scheduled, not confirmed complete. ${wantToolkit ? "Test libraries must be available in the online sandbox; BC online cannot install them from artifacts." : ""}`,
    };
  }
  return {
    succeeded: external.size === 0,
    target: name,
    external: [...external.values()],
    note: "On-prem targets: install these dependencies with your server tooling.",
  };
}

/** Publish runtime .app files placed in .bc-whale/deps (non-Microsoft dependencies) before publishing the repo apps. */
export async function publishDepsFolder(ctx: Ctx & { target?: string; timeoutMs?: number }) {
  const { repo, connection, log } = await connectionFor(ctx, ctx.target);
  const folder = workDir(repo, "deps");
  const files = readdirSync(folder).filter((f) => f.toLowerCase().endsWith(".app"));
  const results = [];
  for (const f of files) {
    const r = await runAltool<any>(["publishapp", join(folder, f), ...connection.args, "--schemaupdatemode", "Synchronize"], {
      log,
      env: connection.env,
      timeoutMs: ctx.timeoutMs ?? 600_000,
    });
    results.push({
      file: f,
      succeeded: r.exitCode === 0 && r.json?.succeeded !== false,
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      message: r.json?.message ?? (r.exitCode === 0 ? undefined : r.output),
    });
    if (r.exitCode !== 0 || r.json?.succeeded === false) break;
  }
  return { succeeded: results.every((r) => r.succeeded), folder, results };
}

export interface CycleOptions extends Ctx {
  target?: string;
  projects?: string[];
  steps?: ("symbols" | "build" | "deps" | "publish" | "test")[];
  codeunits?: string[];
  methods?: string[];
  company?: string;
  batch?: "codeunit" | "app";
  analyzers?: string[];
  failOn?: "none" | "error" | "warning";
  forceSymbols?: boolean;
  schemaUpdateMode?: "Synchronize" | "ForceSync" | "Recreate";
  incremental?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** The inner dev loop in one call: symbols -> build -> deps -> publish -> test. Stops at the first failing step. */
export async function cycle(o: CycleOptions) {
  const steps = o.steps ?? ["symbols", "build", "publish", "test"];
  const result: Record<string, unknown> = {};
  const started = Date.now();
  let ok = true;
  if (steps.includes("symbols")) {
    const { repo } = open(o);
    const empty = !readdirSync(packageCacheDir(repo)).some((f) => f.endsWith(".app"));
    if (empty || o.forceSymbols) {
      const s = await symbols({ ...o, force: o.forceSymbols });
      result.symbols = s;
      ok = s.projects.every((p) => p.succeeded);
    } else result.symbols = { skipped: "package cache present (use forceSymbols to refresh)" };
  }
  if (ok && steps.includes("build")) {
    const b = o.incremental ? await check(o) : await compile({ ...o, includeDependencies: true });
    const built = "build" in b ? b.build : "diagnostics" in b ? b : undefined;
    result.build = built ? { ...b, build: undefined, ...summarizeBuild(built as BuildResult) } : b;
    ok = b.succeeded;
  }
  if (ok && steps.includes("deps")) {
    const d = await deps(o);
    result.deps = d;
    ok = d.succeeded;
  }
  if (ok && steps.includes("publish")) {
    const p = await deploy({ ...o, includeDependencies: true, withDeps: steps.includes("deps") });
    result.publish = p;
    ok = p.succeeded;
  }
  if (ok && steps.includes("test")) {
    // Skip a second compile gate when the build step already compiled every selected test app.
    const tests = testProjectsFor(o);
    const built = steps.includes("build")
      ? new Set(selectProjects(open(o).repo, o.projects, { includeDependencies: true, includeDependents: o.incremental }).map((p) => p.app.id))
      : new Set<string>();
    const covered = (tests ?? selectProjects(open(o).repo, undefined, { testsOnly: true }).map((p) => p.app.id)).every((id) => built.has(id));
    const t = await test({ ...o, projects: tests, build: covered ? "skip" : "incremental" });
    result.test = t;
    ok = t.succeeded;
  }
  return { succeeded: ok, durationMs: Date.now() - started, ...result };
}

/** Tests relevant for a selection: selected test apps, or test apps that depend on selected apps. */
function testProjectsFor(o: CycleOptions): string[] | undefined {
  if (!o.projects?.length) return undefined;
  const { repo } = open(o);
  return selectProjects(repo, o.projects, { includeDependents: true, testsOnly: true }).map((p) => p.app.id);
}

export async function version(ctx: Ctx & VersionOptions) {
  const { repo } = open(ctx);
  return updateVersions(repo, ctx);
}

export async function launch(ctx: Ctx & { target?: string; projects?: string[] }) {
  const { repo, name, target, connection } = await connectionFor(ctx, ctx.target);
  return writeLaunchConfigs(repo, name, target, connection, { projects: ctx.projects });
}

export async function map(ctx: Ctx) {
  const { repo, log } = open(ctx);
  const ws = writeWorkspace(repo, repo.projects);
  const file = join(workDir(repo), "workspace-map.md");
  await runAltool(["workspace", "map", ws, file], { log });
  return { file, markdown: existsSync(file) ? readFileSync(file, "utf8") : undefined };
}

export async function altoolRaw(ctx: Ctx & { args: string[] }) {
  const r = await runAltool(ctx.args, { log: ctx.log, cwd: ctx.repo });
  return { exitCode: r.exitCode, json: r.json, output: r.json ? undefined : r.output.slice(-20000) };
}
