import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Logger } from "./exec.js";
import { effectiveWaitMs, getJob, type Job, jobSummary, listJobs, startJob, waitForJob } from "./jobs.js";
import { errorResponse, type ToolResponse, toolResponse } from "./mcp-response.js";

export const server = new McpServer(
  { name: "bc_whale", version: "0.4.0" },
  {
    instructions: [
      "bc-whale covers the Business Central AL dev life cycle (multi-app repos) with altool only - never use BcContainerHelper.",
      "Typical flow: bc_whale_info -> bc_whale_symbols (once) -> bc_whale_build (fix diagnostics) -> bc_whale_publish -> bc_whale_test, or bc_whale_cycle for all in one.",
      "Every tool accepts 'repo' (absolute path of the repository or any folder inside it). Without it, BC_WHALE_REPO or the server cwd is used.",
      "Long tools (symbols, build, check, publish, test, cycle, fix) run as background jobs: if a call answers status 'running' with a jobId, call bc_whale_job with that jobId until it finishes; never restart the tool meanwhile.",
      "Targets: bc_whale_target_list/add. Local containers: bc_whale_container_create (wait=false) then bc_whale_container_wait.",
      "Projects can be selected by app name, folder, app id or wildcard. Build output: <repo>/.bc-whale/out, symbols: <repo>/.bc-whale/packages.",
      "For an existing container, select the exact project and target; use bc_whale_target_check, bc_whale_launch, and bc_whale_symbols with fromTarget=true and copyToProjects=true. If target symbols are missing, try global sources as well. A successful build against global symbols does not make an older target compatible. Build before any requested publish; verify published apps using bc_whale_container_apps with appId and installed=true. Check AL-Go discovery for excluded tests.",
      "Configured analyzers are required: resolve missing analyzers from a trusted source; do not silently bypass them or change source to overcome tooling failures.",
      "Profiling: bc_whale_profile_schedule on an authorized session, reproduce the slow activity during its window, then bc_whale_profile_collect using its id. Analyze existing local ZIP/CPU profiles with bc_whale_profile_analyze. Never automatically rerun workloads after empty captures.",
    ].join("\n"),
  },
);

export const repo = z.string().optional().describe("Absolute path of the AL repository (or a folder inside it)");
export const projects = z.array(z.string()).optional().describe("Project selection: app names, folders, app ids or wildcards. Default: all");
export const target = z.string().optional().describe("Target name (see bc_whale_target_list). Default: defaultTarget");
/** Codeunit ids or names (wildcards * allowed); numeric ids are accepted as numbers too. */
export const codeunitIds = z.array(z.union([z.string().min(1), z.number().int().positive()]).transform(String));
export const timeoutMs = z.number().int().positive().optional().describe("Timeout per compiler/publish/test process, default 600000 ms");

export const waitMs = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "Max time this call waits before answering status 'running' with a jobId (default 45000, capped at 50000 to stay below client request timeouts); the work continues in the background",
  );

type Extra = { signal: AbortSignal; _meta?: { progressToken?: string | number }; sendNotification: (n: any) => Promise<void> };

const HEARTBEAT_MS = 10_000;

/**
 * Logger that writes to stderr and, when the client asked for it, sends progress notifications.
 * A heartbeat keeps silent phases (compiler, test runner) visible; nothing is sent after dispose.
 */
function progressFor(extra: Extra) {
  const token = extra?._meta?.progressToken;
  let progress = 0;
  let last = 0;
  let lastLine = "working";
  let active = true;
  const send = (message: string) => {
    if (!active || token === undefined) return;
    last = Date.now();
    extra
      .sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++progress, message: message.slice(0, 200) } })
      .catch(() => {});
  };
  const heartbeat = token === undefined ? undefined : setInterval(() => Date.now() - last >= HEARTBEAT_MS && send(lastLine), HEARTBEAT_MS / 2);
  heartbeat?.unref();
  const log: Logger = (line: string) => {
    process.stderr.write(line.endsWith("\n") ? line : `${line}\n`);
    lastLine = line;
    if (Date.now() - last >= 1000) send(line);
  };
  return {
    log,
    dispose: () => {
      active = false;
      if (heartbeat) clearInterval(heartbeat);
    },
  };
}

function text(value: unknown, isError = false): ToolResponse {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError };
}

/** Final answer of a job. A cancelled job never reports its partial result: killed altool runs look like failed builds. */
export function finishedResponse(job: Job, withId: boolean): ToolResponse {
  if (job.status === "cancelled")
    return text({
      ...jobSummary(job),
      error: undefined,
      recentLog: job.recentLog,
      note: "Cancelled. Partial output is not a build or test verdict; server-side sessions may need inspection.",
    });
  if (job.error !== undefined) return errorResponse(job.error);
  const result = job.result;
  return toolResponse(job.tool, withId && result && typeof result === "object" && !Array.isArray(result) ? { jobId: job.id, ...result } : result);
}

function runningResponse(job: Job): ToolResponse {
  return text({
    ...jobSummary(job),
    next: `Still running in the background. Call bc_whale_job with jobId '${job.id}' to wait for the result; do not start ${job.tool} again.`,
  });
}

/** Names of all registered tools, in registration order. */
export const registeredTools: string[] = [];

/**
 * Register a tool. Background tools run as jobs: the call waits up to waitMs and otherwise answers with a jobId,
 * so long builds and test runs are never killed by an MCP client request timeout. Cancelling the call while it
 * still waits cancels the job; afterwards use bc_whale_job with cancel=true.
 */
export function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  fn: (args: z.infer<z.ZodObject<S>>, log: Logger, signal: AbortSignal) => Promise<unknown> | unknown,
  options: { background?: boolean } = {},
) {
  registeredTools.push(name);
  const inputSchema = options.background ? { ...shape, waitMs } : shape;
  server.registerTool(name, { description, inputSchema }, (async (args: any, extra: Extra) => {
    const progress = progressFor(extra);
    try {
      if (!options.background) return toolResponse(name, await fn(args, progress.log, extra.signal));
      const { waitMs: wait, ...rest } = args;
      const job = startJob(name, async (log, signal) => fn(rest, log, signal), progress.log);
      const cancel = () => job.controller.abort();
      extra.signal.addEventListener("abort", cancel, { once: true });
      try {
        return (await waitForJob(job, effectiveWaitMs(wait), extra.signal)) ? finishedResponse(job, false) : runningResponse(job);
      } finally {
        extra.signal.removeEventListener("abort", cancel);
      }
    } catch (e) {
      return errorResponse(e);
    } finally {
      progress.dispose();
    }
  }) as any);
}

export function registerJobTool() {
  registeredTools.push("bc_whale_job");
  server.registerTool(
    "bc_whale_job",
    {
      description:
        "Wait for, inspect or cancel a background job started by a long-running tool (build, check, symbols, publish, test, cycle, fix). Returns the tool's final result when finished, otherwise status 'running' with recent log lines. Without jobId: list jobs. Jobs live in the running MCP server only.",
      inputSchema: { jobId: z.string().optional(), waitMs, cancel: z.boolean().optional().describe("Cancel the job (stops local altool processes)") },
    },
    (async (args: { jobId?: string; waitMs?: number; cancel?: boolean }, extra: Extra) => {
      if (!args.jobId) return text({ jobs: listJobs().map(jobSummary) });
      const job = getJob(args.jobId);
      if (!job)
        return errorResponse(
          `Unknown job '${args.jobId}'. Jobs are kept in memory and are lost when the MCP server restarts; read result files under <repo>/.bc-whale instead.`,
        );
      if (args.cancel && !job.finishedAt) job.controller.abort();
      const progress = progressFor(extra);
      try {
        const finished = await waitForJob(job, args.cancel ? 10_000 : effectiveWaitMs(args.waitMs), extra.signal);
        return finished ? finishedResponse(job, true) : runningResponse(job);
      } finally {
        progress.dispose();
      }
    }) as any,
  );
}
