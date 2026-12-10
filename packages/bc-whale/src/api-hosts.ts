import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { CLI_JS, type Ctx, MCP_JS } from "./api-context.js";
import { editJsonFile, workDir } from "./config.js";
import { loadRepo, type RepoModel } from "./repo.js";
import { outputDir, packageCacheDir } from "./symbols.js";

/**
 * Where MCP servers are registered: Copilot CLI, VS Code user settings, the repo's .vscode/mcp.json,
 * Claude Code user scope (~/.claude.json) and the repo's Claude Code project file (.mcp.json).
 */
export const MCP_HOSTS = ["copilot", "vscode", "repo", "claude", "claude-repo"] as const;
export type McpHost = (typeof MCP_HOSTS)[number];

export function mcpFileFor(host: McpHost, repoRoot: string) {
  if (host === "copilot") return { file: join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "mcp-config.json"), key: "mcpServers" };
  if (host === "vscode") return { file: join(process.env.APPDATA ?? join(homedir(), ".config"), "Code", "User", "mcp.json"), key: "servers" };
  if (host === "claude") return { file: join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json"), key: "mcpServers" };
  if (host === "claude-repo") return { file: join(repoRoot, ".mcp.json"), key: "mcpServers" };
  return { file: join(repoRoot, ".vscode", "mcp.json"), key: "servers" };
}

/** Repo-bound hosts need a repository path. */
export const isRepoHost = (host: McpHost) => host === "repo" || host === "claude-repo";

/** A stdio server entry in the host's format. */
export function stdioEntry(host: McpHost, command: string, args: string[]) {
  return host === "copilot" ? { type: "local", command, args, tools: ["*"] } : { type: "stdio", command, args };
}

/**
 * Register the bc-whale MCP server (and optionally the official AL MCP server for a repo, started through
 * bc-whale so it always uses the newest altool and the shared .bc-whale package cache).
 */
export function registerMcp(
  ctx: Ctx & {
    hosts?: McpHost[];
    almcp?: boolean;
    name?: string;
    businessCentral?: { tenantId?: string; environmentName?: string; company?: string; configurationName?: string };
    azureDevOpsOrganization?: string;
    graphEnterprise?: boolean;
  },
) {
  const hosts = ctx.hosts ?? ["copilot"];
  const root = ctx.repo ? loadRepo(ctx.repo).root : undefined;
  const written: { host: McpHost; file: string; servers: string[] }[] = [];
  if (ctx.azureDevOpsOrganization !== undefined && !ctx.azureDevOpsOrganization.trim()) {
    throw new Error("Azure DevOps organization must not be empty.");
  }
  for (const host of hosts) {
    if (isRepoHost(host) && !root) throw new Error(`${host} host requires a repository path`);
    const { file, key } = mcpFileFor(host, root ?? "");
    const servers: string[] = [];
    const node = process.execPath;
    const entry = (args: string[]) => stdioEntry(host, node, args);
    editJsonFile(file, [key, "bc_whale"], entry([MCP_JS]));
    servers.push("bc_whale");
    if (ctx.almcp && root) {
      const n = ctx.name ?? `almcp-${basename(root)}`;
      editJsonFile(file, [key, n], entry([CLI_JS, "almcp", "--repo", root]));
      servers.push(n);
    }
    if (ctx.businessCentral) {
      const { tenantId, environmentName, company, configurationName } = ctx.businessCentral;
      const headers = Object.fromEntries(
        Object.entries({
          TenantId: tenantId,
          EnvironmentName: environmentName,
          Company: company,
          ConfigurationName: configurationName,
        }).filter(([, value]) => value !== undefined),
      );
      editJsonFile(file, [key, "businesscentral"], {
        type: "http",
        url: "https://mcp.businesscentral.dynamics.com",
        ...(Object.keys(headers).length ? { headers } : {}),
      });
      servers.push("businesscentral");
    }
    if (ctx.azureDevOpsOrganization) {
      const organization = ctx.azureDevOpsOrganization.trim();
      const n = `azure-devops-${organization}`;
      editJsonFile(file, [key, n], {
        type: "http",
        url: `https://mcp.dev.azure.com/${encodeURIComponent(organization)}`,
      });
      servers.push(n);
    }
    if (ctx.graphEnterprise) {
      const n = "microsoft-graph-enterprise";
      editJsonFile(file, [key, n], { type: "http", url: "https://mcp.svc.cloud.microsoft/enterprise" });
      servers.push(n);
    }
    written.push({ host, file, servers });
  }
  return { written, note: "Reload the MCP servers / restart the agent session to pick up the change." };
}

/** Arguments for the official AL MCP server over all projects of a repo (used by `bc-whale almcp`). */
export function almcpArgs(repoPath: string): { args: string[]; cwd: string } {
  const repo: RepoModel = loadRepo(repoPath);
  const out = outputDir(repo);
  const cache = packageCacheDir(repo);
  const caches = [out, cache, ...repo.projects.map((p) => join(p.path, ".alpackages")).filter(existsSync)];
  return {
    cwd: repo.root,
    args: [
      "launchmcpserver",
      ...repo.projects.map((p) => resolve(p.path)),
      "--transport",
      "stdio",
      "--packagecachepath",
      caches.join(";"),
      "--outfolder",
      workDir(repo, "almcp"),
      "--disableTelemetry",
      "--logfile",
      join(workDir(repo, "logs"), "almcp.log"),
    ],
  };
}
