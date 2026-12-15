import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, runAltool } from "./altool.js";
import { workDir } from "./config.js";
import { type Logger, silentLogger } from "./exec.js";
import { type AlProject, appFileName, type RepoModel, selectProjects } from "./repo.js";
import { lastLines, outputDir } from "./symbols.js";
import type { Connection } from "./targets.js";
import { createTestBudget } from "./test-control.js";

export interface PublishOptions {
  /** Immutable package folder for validation runs; defaults to the repo output. */
  packageFolder?: string;
  projects?: string[];
  /** Include test apps (default true). */
  includeTests?: boolean;
  /** Also publish in-repo dependencies of the selection (default true). */
  includeDependencies?: boolean;
  schemaUpdateMode?: "Synchronize" | "ForceSync" | "Recreate";
  forceUpgrade?: boolean;
  /** Stop at the first failing app (default true). */
  stopOnError?: boolean;
  log?: Logger;
  timeoutMs?: number;
  /** Known target state; enables the preflight (see publishPreflight). */
  targetState?: TargetState;
}

export interface TargetState {
  bcVersion?: string;
  installed?: { AppId: string; Version: string; IsInstalled: boolean }[];
}

export interface Preflight {
  /** Problems that make the publish fail on the server; nothing is published. */
  blockers: string[];
  /** In-repo dependencies (not explicitly selected) already installed in the same or a newer version. */
  skipped: { name: string; version: string; installed: string }[];
}

/**
 * Check before publishing: an app whose app.json application is newer than the target platform cannot compile there,
 * and a selected app with a newer version already installed is refused by the server. Dependencies that were only
 * pulled in by the selection are skipped when the target already has them, instead of failing as a downgrade.
 */
export function publishPreflight(projects: AlProject[], explicit: Set<string>, state: TargetState): Preflight {
  const blockers: string[] = [];
  const skipped: Preflight["skipped"] = [];
  for (const p of projects) {
    if (state.bcVersion && p.app.application && compareVersions(p.app.application, state.bcVersion) > 0)
      blockers.push(
        `${p.app.name} requires application ${p.app.application}, but the target runs BC ${state.bcVersion}. Use a target with BC ${p.app.application} or newer.`,
      );
    const installed = state.installed?.find((a) => a.IsInstalled && a.AppId.toLowerCase() === p.app.id.toLowerCase());
    if (!installed || compareVersions(installed.Version, p.app.version) <= 0) continue;
    if (explicit.has(p.app.id))
      blockers.push(
        `${p.app.name} ${installed.Version} is installed, newer than the built ${p.app.version}. Bump the version (bc_whale_version) or uninstall the newer app first.`,
      );
    else skipped.push({ name: p.app.name, version: p.app.version, installed: installed.Version });
  }
  return { blockers, skipped };
}

/** In-repo apps whose installed target version differs from the local source: tests then exercise other code than was checked. */
export function installedVersionWarnings(projects: AlProject[], installed: TargetState["installed"] = []): string[] {
  const warnings: string[] = [];
  for (const p of projects) {
    const app = installed.find((a) => a.IsInstalled && a.AppId.toLowerCase() === p.app.id.toLowerCase());
    if (!app) warnings.push(`${p.app.name} is not installed on the target; tests cannot use the local ${p.app.version}.`);
    else if (compareVersions(app.Version, p.app.version) !== 0)
      warnings.push(`${p.app.name}: target runs ${app.Version}, local source is ${p.app.version}. Tests exercise the installed version.`);
  }
  return warnings;
}

/** Content hash of each app file last published successfully to one target, keyed by app id. */
export type PublishState = Record<string, { version: string; sha256: string }>;

const sha256File = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

function publishStateFile(repo: RepoModel, connection: Connection): string {
  const key = createHash("sha256").update(connection.summary).digest("hex").slice(0, 16);
  return join(workDir(repo, "publish-state"), `${key}.json`);
}

function readPublishState(file: string): PublishState {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as PublishState) : {};
  } catch {
    return {};
  }
}

/**
 * Apps whose installed version equals the built one and whose app file is byte-identical to the one this tool last
 * published to the same target. Publishing them again changes nothing, and the server refuses the identical package
 * ("duplicate package ID"), for example after an incremental build that skipped compiling.
 */
export function unchangedApps(
  projects: AlProject[],
  installed: TargetState["installed"] = [],
  state: PublishState,
  hashOf: (p: AlProject) => string | undefined,
): AlProject[] {
  return projects.filter((p) => {
    const app = installed.find((a) => a.IsInstalled && a.AppId.toLowerCase() === p.app.id.toLowerCase());
    const last = state[p.app.id];
    if (!app || !last || compareVersions(app.Version, p.app.version) !== 0 || last.version !== p.app.version) return false;
    return hashOf(p) === last.sha256;
  });
}

export interface PublishResult {
  succeeded: boolean;
  target: string;
  apps: { name: string; version: string; file?: string; succeeded: boolean; durationMs?: number; exitCode?: number; timedOut?: boolean; message?: string }[];
  preflight?: Preflight;
  /** Apps skipped because the identical app file is already published and installed on this target. */
  unchanged?: string[];
}

export async function publish(repo: RepoModel, connection: Connection, o: PublishOptions = {}): Promise<PublishResult> {
  const log = o.log ?? silentLogger;
  let projects = selectProjects(repo, o.projects, { includeDependencies: o.includeDependencies ?? true, appsOnly: o.includeTests === false });
  const out = o.packageFolder ?? outputDir(repo);
  const result: PublishResult = { succeeded: true, target: connection.summary, apps: [] };
  if (o.targetState) {
    const explicit = new Set(selectProjects(repo, o.projects, { appsOnly: o.includeTests === false }).map((p) => p.app.id));
    const preflight = publishPreflight(projects, explicit, o.targetState);
    result.preflight = preflight;
    if (preflight.blockers.length) return { ...result, succeeded: false };
    const skip = new Set(preflight.skipped.map((s) => s.name));
    for (const s of preflight.skipped) log(`Skipping ${s.name} ${s.version}: ${s.installed} already installed on the target.`);
    const unchanged = unchangedApps(
      projects.filter((p) => !skip.has(p.app.name)),
      o.targetState.installed,
      readPublishState(publishStateFile(repo, connection)),
      (p) => {
        const file = join(out, appFileName(p.app));
        return existsSync(file) ? sha256File(file) : undefined;
      },
    );
    for (const p of unchanged) {
      log(`Skipping ${p.app.name} ${p.app.version}: unchanged since the last publish to this target.`);
      skip.add(p.app.name);
    }
    result.unchanged = unchanged.map((p) => p.app.name);
    projects = projects.filter((p) => !skip.has(p.app.name));
  }
  for (const p of projects) {
    const file = join(out, appFileName(p.app));
    if (!existsSync(file)) {
      result.apps.push({ name: p.app.name, version: p.app.version, succeeded: false, message: "App not built - run build first." });
      result.succeeded = false;
      if (o.stopOnError ?? true) break;
      continue;
    }
    const args = ["publishapp", file, ...connection.args, "--schemaupdatemode", o.schemaUpdateMode ?? "Synchronize"];
    if (o.forceUpgrade) args.push("--forceupgrade");
    log(`Publishing ${p.app.name} ${p.app.version}`);
    const r = await runAltool<any>(args, { log, env: connection.env, timeoutMs: o.timeoutMs ?? 600_000 });
    const ok = r.exitCode === 0 && r.json?.succeeded !== false;
    result.apps.push({
      name: p.app.name,
      version: p.app.version,
      file,
      succeeded: ok,
      durationMs: r.durationMs,
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      message: ok ? r.json?.message : r.timedOut ? "Publish timed out; inspect target state before retrying." : (r.json?.message ?? lastLines(r.output)),
    });
    recordPublish(repo, connection, p, ok ? sha256File(file) : undefined);
    if (!ok) {
      result.succeeded = false;
      if (o.stopOnError ?? true) break;
    }
  }
  return result;
}

/** Remember the published file per target; a failed publish forgets the app so the next run publishes it again. */
function recordPublish(repo: RepoModel, connection: Connection, p: AlProject, sha256: string | undefined) {
  const file = publishStateFile(repo, connection);
  const state = readPublishState(file);
  if (sha256) state[p.app.id] = { version: p.app.version, sha256 };
  else delete state[p.app.id];
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2));
  renameSync(temporary, file);
}

export interface TestOptions {
  /** Use exactly the package set archived for this validation run. */
  packageFolder?: string;
  projects?: string[];
  /** Codeunit ids or names (wildcards * allowed). */
  codeunits?: string[];
  /** Method names (wildcards * allowed). */
  methods?: string[];
  company?: string;
  coverage?: "none" | "procedure" | "line" | "all";
  /**
   * codeunit (default): one runtests call per codeunit; results appear incrementally and a timeout keeps finished
   * codeunits. app: one call per test app; each call pays connection and login once, which matters on slow networks.
   */
  batch?: "codeunit" | "app";
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Internal shared deadline, including an API build gate. */
  deadlineAt?: number;
  log?: Logger;
}

export interface TestFailure {
  codeunit?: string | number;
  method?: string;
  message?: string;
  callStack?: string;
}

export interface TestResult {
  succeeded: boolean;
  target: string;
  message?: string;
  phase?: "build" | "discovery" | "test";
  timedOut?: boolean;
  cancelled?: boolean;
  terminationError?: string;
  serverStateWarning?: string;
  notRunProjects?: string[];
  projects: {
    name: string;
    codeunits: number;
    methods: number;
    passed?: number;
    failed?: number;
    skipped?: number;
    succeeded: boolean;
    failures: TestFailure[];
    resultFile?: string;
    message?: string;
    exitCode?: number;
    timedOut?: boolean;
    cancelled?: boolean;
    terminationError?: string;
  }[];
}

function wildcard(patterns: string[] | undefined) {
  if (!patterns?.length) return () => true;
  const rx = patterns.map(
    (p) =>
      new RegExp(
        `^${p
          .split("*")
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*")}$`,
        "i",
      ),
  );
  return (...values: (string | number)[]) => values.some((v) => rx.some((r) => r.test(String(v))));
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Count method outcomes, not enclosing suite summaries; reject unrecognised outcomes. */
export function summarizeTestJson(json: unknown): { passed: number; failed: number; skipped: number; failures: TestFailure[] } {
  const acc = { passed: 0, failed: 0, skipped: 0, failures: [] as TestFailure[] };
  const visit = (value: unknown, codeunit?: string | number): void => {
    if (Array.isArray(value)) {
      for (const n of value) visit(n, codeunit);
      return;
    }
    const node = record(value);
    if (!node) return;
    const cu = node.codeunitId ?? node.codeUnitId ?? node.codeunit ?? codeunit;
    const outcome = node.result ?? node.outcome ?? node.status;
    const method = node.method ?? node.methodName ?? node.testMethod;
    if (typeof method === "string") {
      if (typeof outcome !== "string") throw new Error(`Missing test outcome for ${method}`);
      const o = outcome.toLowerCase();
      if (["pass", "passed", "success", "succeeded"].includes(o)) acc.passed++;
      else if (["fail", "failed", "failure", "error"].includes(o)) {
        acc.failed++;
        const message = node.message ?? node.errorMessage ?? node.error ?? node.output;
        const stack = node.callStack ?? node.stackTrace;
        acc.failures.push({
          codeunit: typeof cu === "string" || typeof cu === "number" ? cu : undefined,
          method,
          message: typeof message === "string" ? message : undefined,
          callStack: typeof stack === "string" ? stack : undefined,
        });
      } else if (["skip", "skipped", "inconclusive", "ignored"].includes(o)) acc.skipped++;
      else throw new Error(`Unknown test outcome '${outcome}' for ${method}`);
      return;
    }
    for (const [k, v] of Object.entries(node))
      if (v && typeof v === "object" && k !== "properties") visit(v, typeof cu === "string" || typeof cu === "number" ? cu : undefined);
  };
  visit(json);
  return acc;
}

export function testExecutionSucceeded(
  exitCode: number,
  json: unknown,
  summary: { passed: number; failed: number; skipped: number },
  expected: number,
): boolean {
  const data = record(json);
  return (
    exitCode === 0 &&
    !!data &&
    data.succeeded !== false &&
    expected > 0 &&
    summary.passed > 0 &&
    summary.failed === 0 &&
    summary.passed + summary.skipped >= expected
  );
}

/** Consecutive codeunits that report no test outcome at all before the run stops as a connection or server failure. */
export const MAX_EMPTY_RUNS = 3;

/** The reason altool gives for a failed call (its JSON message, e.g. "401 (Unauthorized)"), else the output tail. */
export function failureReason(json: unknown, output: string): string {
  const message = record(json)?.message;
  return typeof message === "string" && message.trim() ? message.trim() : lastLines(output);
}

/** A runtests call that failed without a single method outcome: the server was not reached or not ready, not a test failure. */
export function isEmptyFailedRun(exitCode: number, summary: { passed: number; failed: number; skipped: number }): boolean {
  return exitCode !== 0 && summary.passed + summary.failed + summary.skipped === 0;
}

export async function runTests(repo: RepoModel, connection: Connection, o: TestOptions = {}): Promise<TestResult> {
  const budget = createTestBudget(o.timeoutMs, o.signal, o.deadlineAt);
  const log = o.log ?? silentLogger;
  const projects = o.projects?.length === 0 ? [] : selectProjects(repo, o.projects, { testsOnly: true });
  const out = o.packageFolder ?? outputDir(repo);
  const resultsDir = workDir(repo, "testresults");
  const cuFilter = wildcard(o.codeunits);
  const mFilter = wildcard(o.methods);
  const result: TestResult = {
    succeeded: projects.length > 0,
    target: connection.summary,
    projects: [],
    message: projects.length ? undefined : "No test projects selected; no execution was verified.",
  };
  for (const p of projects) {
    if (budget.timedOut() || budget.cancelled()) {
      result.succeeded = false;
      result.message = budget.cancelled() ? "Test run cancelled; remaining apps were not run." : "Test run deadline exceeded; remaining apps were not run.";
      break;
    }
    const appFile = join(out, appFileName(p.app));
    if (!existsSync(appFile)) {
      result.projects.push({ name: p.app.name, codeunits: 0, methods: 0, succeeded: false, failures: [], message: "Test app not built - run build first." });
      result.succeeded = false;
      break;
    }
    result.phase = "discovery";
    const listed = await runAltool<any>(["listtests", "--appfile", appFile], { log, stream: false, timeoutMs: budget.remaining(), signal: o.signal });
    if (listed.timedOut || listed.cancelled) {
      result.succeeded = false;
      result.timedOut = listed.timedOut;
      result.cancelled = listed.cancelled;
      result.terminationError = listed.terminationError;
      result.message = listed.cancelled ? "Test discovery cancelled; tests were not started." : "Test discovery timed out; tests were not started.";
      break;
    }
    if (listed.exitCode !== 0 || listed.json?.succeeded === false || !Array.isArray(listed.json?.codeunits)) {
      result.projects.push({
        name: p.app.name,
        codeunits: 0,
        methods: 0,
        succeeded: false,
        failures: [],
        message: `Test discovery failed: ${lastLines(listed.output)}`,
      });
      result.succeeded = false;
      break;
    }
    const groups = (listed.json?.codeunits ?? [])
      .filter((c: any) => cuFilter(c.id, c.name))
      .map((c: any) => ({ codeunitId: c.id, testMethods: (c.methods ?? []).map((m: any) => m.name).filter((m: string) => mFilter(m)) }))
      .filter((g: any) => g.testMethods.length);
    const methodCount = groups.reduce((n: number, g: any) => n + g.testMethods.length, 0);
    if (!groups.length) {
      result.projects.push({
        name: p.app.name,
        codeunits: 0,
        methods: 0,
        succeeded: false,
        failures: [],
        message: "No matching tests; no execution was verified.",
      });
      result.succeeded = false;
      break;
    }
    const company = o.company ?? connection.company;
    const coverage = o.coverage && o.coverage !== "none";
    // One runtests call per codeunit, so results appear incrementally and a timeout keeps finished codeunits.
    // Coverage needs a single run because altool overwrites the coverage output per call; batch "app" asks for one.
    const batches: { codeunitId: unknown; testMethods: string[] }[][] = coverage || o.batch === "app" ? [groups] : groups.map((g: any) => [g]);
    log(`Running ${methodCount} test method(s) in ${groups.length} codeunit(s) of ${p.app.name}`);
    if (budget.timedOut() || budget.cancelled()) {
      result.succeeded = false;
      result.message = "Test run cancelled or deadline exceeded before execution; no further tests started.";
      break;
    }
    result.phase = "test";
    const resultFile = join(resultsDir, `${p.app.name}.json`);
    const report = { app: p.app.name, target: connection.summary, complete: false, updatedAt: "", runs: [] as unknown[] };
    const saveReport = () => {
      report.updatedAt = new Date().toISOString();
      const temporary = `${resultFile}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(report, null, 2));
      renameSync(temporary, resultFile);
    };
    saveReport();
    const s = { passed: 0, failed: 0, skipped: 0, failures: [] as TestFailure[] };
    let ok = true;
    let stop: { timedOut?: boolean; cancelled?: boolean; terminationError?: string; exitCode: number } | undefined;
    let message: string | undefined;
    let lastExit = 0;
    let emptyRuns = 0;
    for (const batch of batches) {
      if (budget.timedOut() || budget.cancelled()) {
        stop = { timedOut: budget.timedOut(), cancelled: budget.cancelled(), exitCode: -1 };
        message = "Test run cancelled or deadline exceeded; remaining codeunits were not started.";
        ok = false;
        break;
      }
      const expected = batch.reduce((n, g) => n + g.testMethods.length, 0);
      const ids = batch.map((g) => g.codeunitId).join(",");
      // No method filter -> empty list runs all methods of the codeunit (incl. data-driven variants).
      const runGroups = o.methods?.length ? batch : batch.map((g) => ({ ...g, testMethods: [] }));
      const groupsFile = join(resultsDir, `${p.app.id}.groups.json`);
      writeFileSync(groupsFile, JSON.stringify(runGroups, null, 2));
      const args = ["runtests", "--testgroups", groupsFile, ...connection.args];
      if (company) args.push("--company", company);
      if (coverage)
        args.push(
          "--coverage",
          o.coverage as string,
          "--coverage-output",
          workDir(repo, "coverage", p.app.id),
          "--coverage-format",
          "cobertura",
          "--coverage-source-root",
          p.path,
        );
      if (batches.length > 1) log(`Codeunit ${ids}: running ${expected} method(s)`);
      const r = await runAltool<unknown>(args, { log, env: connection.env, timeoutMs: budget.remaining(), signal: o.signal });
      lastExit = r.exitCode;
      report.runs.push({
        codeunits: ids,
        exitCode: r.exitCode,
        timedOut: r.timedOut || undefined,
        cancelled: r.cancelled || undefined,
        json: r.json,
        output: r.json ? undefined : lastLines(r.output, 200),
      });
      saveReport();
      let parseError: string | undefined;
      let part = { passed: 0, failed: 0, skipped: 0, failures: [] as TestFailure[] };
      try {
        part = summarizeTestJson(r.json);
      } catch (e) {
        parseError = e instanceof Error ? e.message : String(e);
      }
      s.passed += part.passed;
      s.failed += part.failed;
      s.skipped += part.skipped;
      s.failures.push(...part.failures);
      const partOk = !r.timedOut && !r.cancelled && !parseError && testExecutionSucceeded(r.exitCode, r.json, part, expected);
      if (batches.length > 1) log(`Codeunit ${ids}: ${part.passed} passed, ${part.failed} failed, ${part.skipped} skipped`);
      if (!partOk) {
        ok = false;
        message ??=
          parseError ??
          (r.cancelled
            ? "Test execution cancelled."
            : r.timedOut
              ? "Test execution timed out."
              : `Failed, empty or incomplete test execution (codeunit ${ids}, exit ${r.exitCode}); expected at least ${expected} outcomes. ${failureReason(r.json, r.output)}`);
      }
      if (r.timedOut || r.cancelled) {
        stop = r;
        break;
      }
      emptyRuns = !parseError && isEmptyFailedRun(r.exitCode, part) ? emptyRuns + 1 : 0;
      if (emptyRuns >= MAX_EMPTY_RUNS && batch !== batches[batches.length - 1]) {
        message = `Stopped after ${emptyRuns} codeunits in a row without any test outcome (last: codeunit ${ids}, exit ${r.exitCode}): the server was not reached or is not ready. Server answer: ${failureReason(r.json, r.output)} Check the target (bc_whale_target_check, container wait) and rerun.`;
        log(`Stopping: ${emptyRuns} codeunits in a row returned no test outcome; remaining codeunits were not started.`);
        stop = { exitCode: r.exitCode };
        ok = false;
        break;
      }
    }
    report.complete = !stop;
    saveReport();
    result.projects.push({
      name: p.app.name,
      codeunits: groups.length,
      methods: methodCount,
      passed: s.passed,
      failed: s.failed,
      skipped: s.skipped,
      succeeded: ok,
      failures: s.failures.slice(0, 50),
      resultFile,
      exitCode: stop?.exitCode ?? lastExit,
      timedOut: stop?.timedOut,
      cancelled: stop?.cancelled,
      terminationError: stop?.terminationError,
      message: ok ? undefined : message,
    });
    if (!ok) result.succeeded = false;
    const r = stop ?? { timedOut: false, cancelled: false, terminationError: undefined };
    if (r.timedOut || r.cancelled) {
      result.timedOut = r.timedOut;
      result.cancelled = r.cancelled;
      result.terminationError = r.terminationError;
      result.serverStateWarning = `${r.terminationError ? "Local process tree termination could not be confirmed." : "Local altool process tree stopped."} The BC server session may still be running; inspect it before retrying. No server session was killed automatically.`;
      break;
    }
    if (!ok) break;
  }
  result.timedOut ||= budget.timedOut();
  result.cancelled ||= budget.cancelled();
  if (result.timedOut || result.cancelled) result.succeeded = false;
  result.notRunProjects = projects.filter((p) => !result.projects.some((r) => r.name === p.app.name)).map((p) => p.app.name);
  return result;
}
