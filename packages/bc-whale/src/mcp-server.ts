import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Logger } from "./exec.js";
import { errorResponse, toolResponse } from "./mcp-response.js";

export const server = new McpServer(
  { name: "bc_whale", version: "0.3.2" },
  {
    instructions: [
      "bc-whale covers the Business Central AL dev life cycle (multi-app repos) with altool only - never use BcContainerHelper.",
      "Typical flow: bc_whale_info -> bc_whale_symbols (once) -> bc_whale_build (fix diagnostics) -> bc_whale_publish -> bc_whale_test, or bc_whale_cycle for all in one.",
      "Every tool accepts 'repo' (absolute path of the repository or any folder inside it). Without it, BC_WHALE_REPO or the server cwd is used.",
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
export const timeoutMs = z.number().int().positive().optional().describe("Timeout per compiler/publish/test process, default 600000 ms");

type Extra = { signal: AbortSignal; _meta?: { progressToken?: string | number }; sendNotification: (n: any) => Promise<void> };

/** Logger that writes to stderr and, when the client asked for it, sends progress notifications (keeps long calls alive). */
function loggerFor(extra: Extra): Logger {
  const token = extra?._meta?.progressToken;
  let progress = 0;
  let last = 0;
  return (line: string) => {
    process.stderr.write(line.endsWith("\n") ? line : `${line}\n`);
    if (token === undefined) return;
    const now = Date.now();
    if (now - last < 1000) return;
    last = now;
    extra
      .sendNotification({ method: "notifications/progress", params: { progressToken: token, progress: ++progress, message: line.slice(0, 200) } })
      .catch(() => {});
  };
}

/** Names of all registered tools, in registration order. */
export const registeredTools: string[] = [];

export function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  fn: (args: z.infer<z.ZodObject<S>>, log: Logger, signal: AbortSignal) => Promise<unknown> | unknown,
) {
  registeredTools.push(name);
  server.registerTool(name, { description, inputSchema: shape }, (async (args: any, extra: Extra) => {
    try {
      return toolResponse(name, await fn(args, loggerFor(extra), extra.signal));
    } catch (e) {
      return errorResponse(e);
    }
  }) as any);
}
