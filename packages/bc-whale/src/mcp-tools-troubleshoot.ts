import { z } from "zod";
import * as api from "./api.js";
import { repo, target, timeoutMs, tool } from "./mcp-server.js";

export function registerTroubleshootTools() {
  tool("bc_whale_doctor", "Check prerequisites: altool version, docker, az login, git, config location.", {}, () => api.doctor());
  tool(
    "bc_whale_validate",
    "Validate a baseline-to-candidate upgrade on an authorized disposable Docker target. Use company or explicit companies. Optional hash-pinned baselinePackages replace production baseline builds; baseline test fixtures still compile. Warnings fail by default; failOn:error retains warnings. Seeds persistent data and verifies installed versions and preservation. Synchronize only; no cleanup, downgrade or SaaS Admin API. Non-Docker inspection is blocked; captures are separate.",
    {
      repo,
      baselineRepo: z.string().min(1),
      projects: z.array(z.string().min(1)).min(1),
      target: z.string().min(1),
      company: z.string().min(1).optional(),
      companies: z.array(z.string().min(1)).min(1).optional(),
      baselinePackages: z
        .array(z.object({ file: z.string().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/i) }))
        .min(1)
        .optional(),
      failOn: z.enum(["error", "warning"]).optional(),
      seedCodeunits: z.array(z.string().min(1)).min(1),
      seedMethods: z.array(z.string().min(1)).min(1),
      verifyCodeunits: z.array(z.string().min(1)).min(1),
      verifyMethods: z.array(z.string().min(1)).min(1),
      authorizedDisposableTarget: z.boolean(),
      timeoutMs,
    },
    (a, log) => api.validateLifecycle({ ...a, log }),
    { background: true },
  );
  tool(
    "bc_whale_analyzers",
    "Resolve all configured custom analyzers with hashes; missing analyzers block build/check. Optional source provisions an explicitly trusted local ALCops suite including companion DLLs.",
    { repo, source: z.string().optional() },
    (a) => api.analyzers(a),
  );
  tool(
    "bc_whale_fix_start",
    "Reproduce a concrete bug with a fresh strict build, optionally publish and run regression tests on an explicitly chosen target. Record immutable baseline and source hashes. Deploys only when target is supplied. Returns id for verification; agent implements correction using AL MCP and sources.",
    {
      repo,
      issue: z.string().min(1),
      projects: z.array(z.string()).min(1),
      target,
      codeunits: z.array(z.string()).optional(),
      methods: z.array(z.string()).optional(),
    },
    (a, log) => api.fixStart({ ...a, log }),
    { background: true },
  );
  tool(
    "bc_whale_fix_verify",
    "Verify source corrections against the recorded baseline with a fresh strict build and, if baseline selected a target, publish/tests. Fails unchanged sources, configuration bypasses and missing execution. Writes evidence report; never edits code itself.",
    {
      repo,
      id: z.string().uuid(),
    },
    (a, log) => api.fixVerify({ ...a, log }),
    { background: true },
  );
  tool(
    "bc_whale_debug_register",
    "Register official AL snapshot debugging and CPU profiling MCP proxies for an explicitly chosen target. Resolves credentials at startup, never writes passwords. Capture is a separate operation on selected sessions; production requires explicit approval.",
    {
      repo,
      target: z.string(),
      hosts: z.array(z.enum(["copilot", "vscode", "repo"])).optional(),
      apiPort: z.number().int().positive().max(65535).optional(),
      allowProduction: z.boolean().optional(),
    },
    (a) => api.registerTroubleshooting(a),
  );

  const profileDeadline = z
    .number()
    .int()
    .min(1)
    .max(3_600_000)
    .optional()
    .describe("Total proxy-operation deadline, including connection/retries; bounded local cleanup may take up to 6 seconds");
  tool(
    "bc_whale_profile_schedule",
    "Arm official AL CPU profiling on an explicitly authorized NST session. Requires BC 2026 wave 2+ capabilities. Returns a persistent capture id and the official nextStep: show that nextStep to the user verbatim and reproduce the slow activity during the window before collecting. Does not execute a workload, publish or call the Admin API. Local cancellation may leave the remote schedule armed until its window ends.",
    {
      repo,
      target: z.string().min(1),
      sessionId: z.number().int().positive(),
      authorizedSession: z.boolean(),
      durationSeconds: z.number().int().min(1).max(3600).optional(),
      samplingIntervalMs: z.union([z.literal(50), z.literal(100), z.literal(150)]).optional(),
      profileCreationThresholdMs: z.number().int().nonnegative().optional(),
      description: z.string().max(200).optional(),
      apiPort: z.number().int().positive().max(65535).optional(),
      allowProduction: z.boolean().optional(),
      timeoutMs: profileDeadline,
    },
    (a, log, signal) => api.profileSchedule({ ...a, log, signal }),
  );
  tool(
    "bc_whale_profile_collect",
    "Stop and collect a previously armed capture using its persistent bc-whale id. Call after the activity ran/window ended, or when the user explicitly requests early collection. Retries only delayed empty results from the SAME schedule under one deadline (default 180000ms). Archives and analyzes real CPU evidence locally. Empty results are unverified, never successful. Does not rerun workloads or terminate BC sessions. Production needs explicit permission again.",
    {
      repo,
      id: z.string().uuid(),
      allowProduction: z.boolean().optional(),
      timeoutMs: profileDeadline,
    },
    (a, log, signal) => api.profileCollect({ ...a, log, signal }),
  );
  tool(
    "bc_whale_profile_analyze",
    "Analyze a local .zip or .alcpuprofile without BC access. Returns self/inclusive hotspots, idle exclusions, activity SQL/HTTP metrics, session memory when embedded, sparse-sample warnings and a persistent JSON report. CPU sampling is not a benchmark; missing memory stays unavailable. Sensitive evidence remains local.",
    {
      file: z.string().min(1),
      top: z.number().int().min(1).max(50).optional(),
      reportFile: z.string().min(1).optional(),
      timeoutMs: profileDeadline,
    },
    (a, _log, signal) => api.profileAnalyze({ ...a, signal }),
  );
}
