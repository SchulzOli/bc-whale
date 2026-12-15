import { z } from "zod";
import * as api from "./api.js";
import { compactBuild } from "./build.js";
import { codeunitIds, projects, repo, target, timeoutMs, tool } from "./mcp-server.js";

export function registerLifecycleTools() {
  tool(
    "bc_whale_info",
    "Describe the AL repo: projects (name, id, version, app/test), build order levels, in-repo and external dependencies, effective config (analyzers, ruleset, failOn) and targets.",
    { repo },
    (a, log) => api.info({ repo: a.repo, log }),
  );

  tool(
    "bc_whale_symbols",
    "Download symbols (Microsoft + AppSource dependencies) for the projects into the shared package cache. Default source: global NuGet feeds, no server needed. fromTarget=true downloads from the target server/environment instead (needed for PTE dependencies only installed there).",
    {
      repo,
      projects,
      fromTarget: z.boolean().optional(),
      target,
      force: z.boolean().optional().describe("Re-download"),
      copyToProjects: z.boolean().optional().describe("Also copy into each project's .alpackages for the VS Code AL extension"),
    },
    (a, log) => api.symbols({ ...a, log }),
    { background: true },
  );

  tool(
    "bc_whale_build",
    "Compile projects in dependency order with altool workspace compile (in-repo dependencies always come from the fresh build, never from the cache). Returns per-project status, the .app files and structured diagnostics (file, line, column, rule, message). Use after editing AL code.",
    {
      repo,
      projects,
      includeDependencies: z.boolean().optional().describe("Also build in-repo dependencies of the selection (default true)"),
      analyzers: z.array(z.string()).optional().describe("Override analyzers: CodeCop, UICop, AppSourceCop, PTECop"),
      failOn: z.enum(["none", "error", "warning"]).optional(),
      includeInfo: z.boolean().optional().describe("Include Info/Hidden (default true); archive always complete"),
      maxDiagnostics: z.number().int().nonnegative().optional().describe("Response preview limit (default 50); use bc_whale_diagnostics for all"),
      timeoutMs,
    },
    async (a, log, signal) =>
      compactBuild(await api.compile({ ...a, includeDependencies: a.includeDependencies ?? true, maxDiagnostics: a.maxDiagnostics ?? 50, log, signal })),
    { background: true },
  );

  tool(
    "bc_whale_check",
    "Fast bugfix check: detect content changes, build affected apps and transitive dependents with fresh dependencies. Reuse only successful checks with identical inputs and output hashes. Returns compiler diagnostics, source snippets/hashes, rule help links and diagnostic delta. Does not publish or run tests.",
    {
      repo,
      projects,
      force: z.boolean().optional(),
      analyzers: z.array(z.string()).optional(),
      failOn: z.enum(["none", "error", "warning"]).optional(),
      timeoutMs,
    },
    async (a, log, signal) => {
      const r = await api.check({ ...a, maxDiagnostics: 50, log, signal });
      return r.build ? { ...r, build: compactBuild(r.build) } : r;
    },
    { background: true },
  );

  tool(
    "bc_whale_diagnostics",
    "Read all archived Error/Warning/Info/Hidden diagnostics without recompiling. Includes source location, snapshot SHA256/snippet and compiler helpLink. Follow nextOffset until absent. resolved IDs mean no longer reported, not proof of correctness.",
    {
      repo,
      runId: z.string().optional(),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(200).optional(),
      severity: z.enum(["Error", "Warning", "Info", "Hidden"]).optional(),
      project: z.string().optional(),
    },
    (a) => api.diagnostics({ ...a, limit: a.limit ?? 20 }),
  );

  tool(
    "bc_whale_publish",
    "Publish built apps (.bc-whale/out) to a target in dependency order (dev endpoint, altool publishapp). Build first.",
    {
      repo,
      projects,
      target,
      includeTests: z.boolean().optional().describe("Default true"),
      includeDependencies: z.boolean().optional().describe("Default true"),
      withDeps: z.boolean().optional().describe("First publish runtime packages from .bc-whale/deps"),
      schemaUpdateMode: z.enum(["Synchronize", "ForceSync", "Recreate"]).optional(),
      forceUpgrade: z.boolean().optional(),
      timeoutMs,
    },
    (a, log) => api.deploy({ ...a, includeDependencies: a.includeDependencies ?? true, log }),
    { background: true },
  );

  tool(
    "bc_whale_test",
    "Compile gate (default incremental: skipped when sources and outputs are unchanged since the last successful check), then AL test discovery and execution, one runtests call per codeunit, under one total deadline (default 600000 ms). Results are written to .bc-whale/testresults/<app>.json after each codeunit. Compile errors start no tests. Runs as a background job: a status 'running' answer carries a jobId for bc_whale_job. Cancelling the job terminates the local altool process tree; server sessions may require inspection. Never publishes; use cycle build,publish,test for changed source.",
    {
      repo,
      projects,
      target,
      codeunits: codeunitIds.optional(),
      methods: z.array(z.string()).optional(),
      company: z.string().optional(),
      batch: z
        .enum(["codeunit", "app"])
        .optional()
        .describe("codeunit (default): one runtests call per codeunit, incremental results. app: one call per test app, one login (faster on slow networks)"),
      coverage: z.enum(["none", "procedure", "line", "all"]).optional(),
      build: z
        .enum(["incremental", "fresh", "skip"])
        .optional()
        .describe("Compile gate: incremental (default), fresh (always recompile) or skip (apps already built and published)"),
      timeoutMs: z.number().int().positive().optional().describe("Total deadline for build, discovery and all test apps; default 600000 ms"),
    },
    (a, log, signal) => api.test({ ...a, log, signal }),
    { background: true },
  );

  tool(
    "bc_whale_cycle",
    "Inner dev loop in one call: symbols (only if cache empty) -> build -> [deps] -> publish -> test. Stops at the first failing step. With projects set, only relevant test apps run. The test step reuses the build step instead of compiling again. Runs as a background job: a status 'running' answer carries a jobId for bc_whale_job.",
    {
      repo,
      projects,
      target,
      steps: z
        .array(z.enum(["symbols", "build", "deps", "publish", "test"]))
        .optional()
        .describe("Default: symbols, build, publish, test"),
      codeunits: codeunitIds.optional(),
      methods: z.array(z.string()).optional(),
      company: z.string().optional().describe("Company for the test step. Default: the target's company"),
      batch: z
        .enum(["codeunit", "app"])
        .optional()
        .describe("codeunit (default): one runtests call per codeunit, incremental results. app: one call per test app, one login (faster on slow networks)"),
      failOn: z.enum(["none", "error", "warning"]).optional(),
      forceSymbols: z.boolean().optional(),
      schemaUpdateMode: z.enum(["Synchronize", "ForceSync", "Recreate"]).optional(),
      incremental: z.boolean().optional().describe("Use cached successful build checks; publish and tests are still executed"),
      timeoutMs,
    },
    (a, log, signal) => api.cycle({ ...a, log, signal }),
    { background: true },
  );

  tool(
    "bc_whale_deps",
    "Install missing dependencies on the target: docker -> Microsoft apps + test toolkit from the container's artifact; cloud -> AppSource apps via admin API. Also publishes .app files placed in <repo>/.bc-whale/deps.",
    { repo, projects, target, testToolkit: z.boolean().optional(), apps: z.array(z.string()).optional().describe("Additional Microsoft app names") },
    (a, log) => api.deps({ ...a, log }),
    { background: true },
  );

  tool(
    "bc_whale_version",
    "Bump or set app versions; keeps in-repo dependency versions consistent. Formatting of app.json is preserved.",
    {
      repo,
      projects,
      bump: z.enum(["major", "minor", "build", "revision"]).optional(),
      set: z.string().optional().describe("Exact 4-part version"),
      application: z.string().optional().describe("Also set application version (and platform major)"),
      dryRun: z.boolean().optional(),
    },
    (a, log) => api.version({ ...a, log }),
  );

  tool(
    "bc_whale_launch",
    "Write a 'bc-whale: <target>' configuration into each project's .vscode/launch.json (for F5 debugging in VS Code).",
    { repo, projects, target },
    (a, log) => api.launch({ ...a, log }),
  );

  tool("bc_whale_map", "Mermaid dependency map of the repo's AL projects.", { repo }, (a, log) => api.map({ ...a, log }));

  tool(
    "bc_whale_altool",
    "Escape hatch: run the resolved altool (newest AL extension) with raw arguments, e.g. ['gpm','<app>'] or ['doc','build',...].",
    { repo, args: z.array(z.string()) },
    (a, log) => api.altoolRaw({ ...a, log }),
  );
}
