import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveAltool } from "./altool.js";
import { resolveAnalyzers } from "./analyzers.js";
import { type Ctx, open } from "./api-context.js";
import { compile, deploy, test } from "./api-lifecycle.js";
import { type EffectiveConfig, workDir } from "./config.js";
import { verifyFixEvidence } from "./fix.js";
import { captureInputs } from "./loop.js";
import { type RepoModel, selectProjects } from "./repo.js";

interface FixSession {
  id: string;
  issue: string;
  projects: string[];
  target?: string;
  codeunits?: string[];
  methods?: string[];
  baseline: { succeeded: boolean; reportFile: string; test?: Awaited<ReturnType<typeof test>> };
  inputs: ReturnType<typeof captureInputs>;
}

async function captureFixInputs(repo: RepoModel, cfg: EffectiveConfig) {
  const tool = await resolveAltool();
  const resolution = resolveAnalyzers(repo, cfg, dirname(tool.path));
  if (!resolution.succeeded) throw new Error(`Configured analyzers missing: ${resolution.missing.join(", ")}. ${resolution.hint}`);
  return captureInputs(repo, cfg, JSON.stringify(tool), [tool.path, ...resolution.resolved.map((a) => a.path)]);
}

export async function fixStart(ctx: Ctx & { issue: string; projects: string[]; target?: string; codeunits?: string[]; methods?: string[] }) {
  if (!ctx.issue.trim() || !ctx.projects.length) throw new Error("A concrete issue and explicit projects are required.");
  const { repo, cfg } = open(ctx);
  const selected = selectProjects(repo, ctx.projects, { includeDependents: true });
  if (ctx.target && !selected.some((p) => p.isTest))
    throw new Error("No test apps in the selected bugfix scope. Add a regression test app before selecting a runtime target.");
  const inputs = await captureFixInputs(repo, cfg);
  const b = await compile({ ...ctx, projects: selected.map((p) => p.app.id), failOn: "warning", maxDiagnostics: 50 });
  if (!b.complete || b.timedOut) throw new Error(`Baseline incomplete: ${b.reportFile}. Resolve infrastructure failures before recording a bug.`);
  if (!b.succeeded && !b.projects.some((p) => p.errors > 0 || p.warnings > 0))
    throw new Error(`Compiler process failed without actionable diagnostics: ${b.reportFile}. This is not a reproduced code defect.`);
  let t: Awaited<ReturnType<typeof test>> | undefined;
  if (b.succeeded && ctx.target) {
    const p = await deploy({ ...ctx, projects: selected.map((p) => p.app.id) });
    if (!p.succeeded) throw new Error("Baseline deployment failed; inspect the target before retrying.");
    t = await test({ ...ctx, projects: selected.filter((p) => p.isTest).map((p) => p.app.id) });
    if (!t.projects.some((p) => (p.failed ?? 0) > 0))
      throw new Error("No failing test was reproduced; empty/discovery/infrastructure failures are not a bug baseline.");
  }
  const baseline = { succeeded: b.succeeded && (t?.succeeded ?? true), reportFile: b.reportFile, test: t };
  if (baseline.succeeded) throw new Error("No failing diagnostics or tests reproduced. Add a regression test or select the correct scenario.");
  const reproduced = await captureFixInputs(repo, cfg);
  if (inputs.shared !== reproduced.shared || JSON.stringify(inputs.sources) !== JSON.stringify(reproduced.sources))
    throw new Error("Inputs changed during reproduction; rerun fix start after symbol downloads or source edits have finished.");
  const id = randomUUID();
  const session: FixSession = {
    id,
    issue: ctx.issue,
    projects: selected.map((p) => p.app.id),
    target: ctx.target,
    codeunits: ctx.codeunits,
    methods: ctx.methods,
    baseline,
    inputs,
  };
  const file = join(workDir(repo, "fixes"), `${id}.json`);
  writeFileSync(file, JSON.stringify(session, null, 2));
  return {
    succeeded: true,
    id,
    file,
    baseline,
    diagnostics: b.diagnostics,
    next: "Use source evidence and AL MCP symbol relations to implement the smallest correction, then call bc_whale_fix_verify with this id. Never suppress rules merely to pass.",
  };
}

export async function fixVerify(ctx: Ctx & { id: string }) {
  if (!/^[a-f0-9-]{36}$/i.test(ctx.id)) throw new Error("Invalid fix id");
  const { repo, cfg } = open(ctx);
  const file = join(workDir(repo, "fixes"), `${ctx.id}.json`);
  const session: FixSession = JSON.parse(readFileSync(file, "utf8"));
  const before = await captureFixInputs(repo, cfg);
  const changed = session.projects.filter((id) => session.inputs.sources[id] !== before.sources[id]);
  if (session.inputs.shared !== before.shared)
    throw new Error("Shared configuration/resources changed; reproduce a new baseline to prevent bypassing analyzers/rules.");
  const b = await compile({ ...ctx, projects: session.projects, failOn: "warning", maxDiagnostics: 50 });
  let t: Awaited<ReturnType<typeof test>> | undefined;
  if (b.succeeded && session.target) {
    const p = await deploy({ ...ctx, projects: session.projects, target: session.target });
    if (!p.succeeded) return { succeeded: false, build: b, publish: p, message: "Fix deployment failed; no successful verification recorded." };
    const tests = selectProjects(repo, session.projects, { testsOnly: true }).map((p) => p.app.id);
    t = await test({ ...ctx, projects: tests, target: session.target, codeunits: session.codeunits, methods: session.methods });
  }

  const after = await captureFixInputs(repo, cfg);
  const stable = before.shared === after.shared && JSON.stringify(before.sources) === JSON.stringify(after.sources);
  const gate = verifyFixEvidence(session.baseline, { succeeded: b.succeeded && (t?.succeeded ?? true) && stable }, changed.length > 0);
  const result = {
    ...gate,
    id: session.id,
    issue: session.issue,
    changedProjects: changed,
    build: b,
    test: t,
    baseline: session.baseline,
    verifiedAt: new Date().toISOString(),
    scope: session.target ? "compile-publish-test" : "diagnostics-only; runtime behavior not verified",
  };
  const reportFile = join(workDir(repo, "fixes"), `${ctx.id}.verification.json`);
  writeFileSync(reportFile, JSON.stringify(result, null, 2));
  return { ...result, reportFile };
}
