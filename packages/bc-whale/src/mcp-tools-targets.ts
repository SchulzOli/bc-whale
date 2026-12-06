import { z } from "zod";
import * as api from "./api.js";
import type { Target } from "./config.js";
import { repo, target, tool } from "./mcp-server.js";

export function registerTargetTools() {
  tool("bc_whale_target_list", "List configured targets and the default target.", { repo }, async (a) => (await api.info({ repo: a.repo })).targets);

  tool(
    "bc_whale_target_add",
    "Add or update a deployment target. type docker -> container; cloud -> environmentName (+tenant); onprem -> server url, serverInstance, authentication.",
    {
      repo,
      name: z.string(),
      type: z.enum(["docker", "cloud", "onprem"]),
      container: z.string().optional(),
      environmentName: z.string().optional(),
      environmentType: z.enum(["Sandbox", "Production"]).optional(),
      tenant: z.string().optional(),
      server: z.string().optional(),
      serverInstance: z.string().optional(),
      port: z.number().int().optional(),
      authentication: z.enum(["Windows", "UserPassword", "AAD"]).optional(),
      username: z.string().optional(),
      passwordEnv: z.string().optional().describe("Name of the env var that holds the password"),
      company: z.string().optional(),
      scope: z.enum(["user", "repo"]).optional().describe("user = ~/.bc-whale/config.json (default), repo = <repo>/bc-whale.json"),
      makeDefault: z.boolean().optional(),
    },
    (a) => {
      const { repo: r, name, scope, makeDefault, type, ...rest } = a;
      const clean = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
      return api.targetAdd({ repo: r, name, scope, makeDefault, target: { type, ...clean } as Target });
    },
  );

  tool("bc_whale_target_remove", "Remove a target.", { repo, name: z.string(), scope: z.enum(["user", "repo"]).optional() }, (a) => api.targetRemove(a));

  tool("bc_whale_target_check", "Resolve a target to its connection (validates container state and credentials).", { repo, target }, (a, log) =>
    api.targetCheck({ ...a, log }),
  );
}
