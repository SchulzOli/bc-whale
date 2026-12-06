import { createHash } from "node:crypto";
import { basename } from "node:path";
import { resolveAltool, runAltool } from "./altool.js";
import { CLI_JS, type Ctx, connectionFor, open } from "./api-context.js";
import { type McpHost, mcpFileFor } from "./api-hosts.js";
import { editJsonFile, resolveTargetName, workDir } from "./config.js";
import { mergeEnv } from "./exec.js";
import { analyzeProfileFileAsync } from "./profile-analysis.js";
import { collectProfile, createProfileBudget, readCapture, scheduleProfile } from "./profiling.js";
import { resolveConnection } from "./targets.js";
import { type ProxyKind, proxyArguments } from "./troubleshoot.js";

export async function troubleshootingProxy(ctx: Ctx & { target: string; kind: ProxyKind; apiPort?: number; allowProduction?: boolean }) {
  const { repo, connection, target } = await connectionFor(ctx, ctx.target);
  if (target.type === "cloud" && target.environmentType === "Production" && !ctx.allowProduction)
    throw new Error("Production troubleshooting requires explicit allowProduction.");
  const tool = await resolveAltool();
  const command = ctx.kind === "profile" ? "launchprofilingmcpproxy" : "launchsnapshotmcpproxy";
  const help = await runAltool([command, "--help"], { stream: false });
  if (help.exitCode !== 0 || !help.output.includes(command)) throw new Error(`Installed altool does not support ${command}. Update the AL extension.`);
  const args = proxyArguments(ctx.kind, connection, workDir(repo, "profiles"), ctx.apiPort);
  return { command: tool.path, args, cwd: repo.root, env: connection.env };
}

async function profileTarget(ctx: Ctx & { target: string; apiPort?: number; allowProduction?: boolean; signal?: AbortSignal }) {
  ctx.signal?.throwIfAborted();
  if (!ctx.target?.trim()) throw new Error("Profiling requires an explicit target.");
  const { repo, cfg, log } = open(ctx);
  const { target } = resolveTargetName(cfg, ctx.target);
  if (target.type === "cloud" && target.environmentType === "Production" && !ctx.allowProduction)
    throw new Error("Production profiling requires explicit allowProduction on schedule and collect.");
  const identity =
    target.type === "cloud"
      ? { type: target.type, environmentName: target.environmentName, environmentType: target.environmentType ?? "Sandbox", tenant: target.tenant }
      : target.type === "docker"
        ? { type: target.type, container: target.container }
        : {
            type: target.type,
            server: target.server,
            serverInstance: target.serverInstance ?? "BC",
            tenant: target.tenant,
            authentication: target.authentication ?? "UserPassword",
          };
  const targetFingerprint = createHash("sha256")
    .update(JSON.stringify({ identity, apiPort: ctx.apiPort }))
    .digest("hex");
  const connection = await resolveConnection(target, ctx.signal);
  const tool = await resolveAltool(ctx.signal);
  ctx.signal?.throwIfAborted();
  return {
    root: workDir(repo, "profiles", "captures"),
    target: ctx.target,
    targetFingerprint,
    log,
    proxy: {
      command: tool.path,
      args: proxyArguments("profile", connection, workDir(repo, "profiles"), ctx.apiPort),
      cwd: repo.root,
      env: Object.fromEntries(Object.entries(mergeEnv(connection.env)).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    },
  };
}

export async function profileSchedule(
  ctx: Ctx & {
    target: string;
    sessionId: number;
    authorizedSession: boolean;
    allowProduction?: boolean;
    apiPort?: number;
    durationSeconds?: number;
    samplingIntervalMs?: number;
    profileCreationThresholdMs?: number;
    description?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  },
) {
  if (!ctx.authorizedSession) throw new Error("Profiling requires explicit authorization for the selected session.");
  const b = createProfileBudget(ctx.timeoutMs ?? 60_000, ctx.signal);
  try {
    return await scheduleProfile({ ...ctx, ...(await profileTarget({ ...ctx, signal: b.signal })), signal: b.signal });
  } catch (error) {
    return profilePreparationFailure(error, b.signal);
  } finally {
    b.dispose();
  }
}

export async function profileCollect(ctx: Ctx & { id: string; allowProduction?: boolean; timeoutMs?: number; signal?: AbortSignal }) {
  const b = createProfileBudget(ctx.timeoutMs ?? 180_000, ctx.signal);
  try {
    const { repo } = open(ctx);
    const state = readCapture(workDir(repo, "profiles", "captures"), ctx.id);
    return await collectProfile({
      ...ctx,
      ...(await profileTarget({ ...ctx, target: state.target, apiPort: state.apiPort, signal: b.signal })),
      signal: b.signal,
    });
  } catch (error) {
    return { ...profilePreparationFailure(error, b.signal), id: ctx.id };
  } finally {
    b.dispose();
  }
}

function profilePreparationFailure(error: unknown, signal: AbortSignal) {
  const timedOut = signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError";
  return {
    succeeded: false as const,
    timedOut,
    cancelled: signal.aborted && !timedOut,
    error: error instanceof Error ? error.message : String(error),
    phase: "preparation",
  };
}

export async function profileAnalyze(ctx: { file: string; top?: number; reportFile?: string; timeoutMs?: number; signal?: AbortSignal }) {
  const b = createProfileBudget(ctx.timeoutMs ?? 60_000, ctx.signal);
  try {
    return await analyzeProfileFileAsync(ctx.file, { ...ctx, signal: b.signal });
  } finally {
    b.dispose();
  }
}

export async function registerTroubleshooting(ctx: Ctx & { target: string; hosts?: McpHost[]; apiPort?: number; allowProduction?: boolean }) {
  // Validate capability and target now; credentials are never written to config.
  await troubleshootingProxy({ ...ctx, kind: "profile" });
  await troubleshootingProxy({ ...ctx, kind: "snapshot" });
  const root = open(ctx).repo.root;
  const written: { file: string; servers: string[] }[] = [];
  for (const host of ctx.hosts ?? ["copilot"]) {
    const { file, key } = mcpFileFor(host, root);
    const servers: string[] = [];
    for (const kind of ["profile", "snapshot"] as const) {
      const name = `bc-whale-${kind}-${basename(root)}-${ctx.target}`;
      const args = [CLI_JS, "debug", "proxy", "--kind", kind, "--target", ctx.target, "--repo", root];
      if (ctx.apiPort !== undefined) args.push("--api-port", String(ctx.apiPort));
      if (ctx.allowProduction) args.push("--allow-production");
      editJsonFile(
        file,
        [key, name],
        host === "copilot" ? { type: "local", command: process.execPath, args, tools: ["*"] } : { type: "stdio", command: process.execPath, args },
      );
      servers.push(name);
    }
    written.push({ file, servers });
  }
  return {
    succeeded: true,
    written,
    note: "Restart these MCP servers. Capture requires BC 2026 wave 2+ server capabilities/permissions and an explicitly selected session; registration does not start capture.",
    sources: ["https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/developer/devenv-al-tool"],
  };
}
