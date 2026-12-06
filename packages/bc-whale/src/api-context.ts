import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, resolveTargetName } from "./config.js";
import { type Logger, silentLogger } from "./exec.js";
import { loadRepo } from "./repo.js";
import { resolveConnection } from "./targets.js";

export interface Ctx {
  repo?: string;
  log?: Logger;
}

const here = dirname(fileURLToPath(import.meta.url));
export const CLI_JS = join(here, "cli.js");
export const MCP_JS = join(here, "mcp.js");

export function open(ctx: Ctx) {
  const repo = loadRepo(ctx.repo ?? process.env.BC_WHALE_REPO ?? process.cwd());
  if (!repo.projects.length) throw new Error(`No AL projects (app.json) found under ${repo.root}. Pass the repository path.`);
  return { repo, cfg: loadConfig(repo), log: ctx.log ?? silentLogger };
}

export async function connectionFor(ctx: Ctx, targetName?: string) {
  const { repo, cfg, log } = open(ctx);
  const { name, target } = resolveTargetName(cfg, targetName);
  return { repo, cfg, log, name, target, connection: await resolveConnection(target) };
}
