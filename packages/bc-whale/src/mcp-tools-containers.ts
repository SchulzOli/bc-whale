import { z } from "zod";
import * as api from "./api.js";
import { TEST_TOOLKIT_APPS } from "./docker.js";
import { repo, tool } from "./mcp-server.js";

export function registerContainerTools() {
  tool("bc_whale_container_list", "List local BC containers (state, version, country, ip, auth).", {}, () => api.containers.list());

  tool(
    "bc_whale_container_create",
    "Create a local BC container from an artifact with the generic image (no BcContainerHelper) and register it as target. Use wait=false and then bc_whale_container_wait, because the first start takes 10-20 minutes.",
    {
      repo,
      name: z.string(),
      artifact: z.string().describe("e.g. sandbox/29/de, onprem/latest/w1, 29.0.54011.55816/de or a full artifact URL"),
      country: z.string().optional(),
      username: z.string().optional().describe("Default admin"),
      passwordEnv: z.string().optional().describe("Env var with the password; default: generated and stored with DPAPI"),
      auth: z.enum(["NavUserPassword", "Windows"]).optional(),
      memory: z.string().optional(),
      licenseFile: z.string().optional(),
      publishPorts: z.boolean().optional(),
      replace: z.boolean().optional(),
      wait: z.boolean().optional().describe("Default false for MCP"),
      makeDefault: z.boolean().optional(),
    },
    (a, log) => {
      const { passwordEnv, ...o } = a;
      return api.containers.create({ ...o, password: passwordEnv ? process.env[passwordEnv] : undefined, wait: a.wait ?? false, log });
    },
  );

  tool(
    "bc_whale_container_wait",
    "Wait until a container is ready: 'Ready for connections!' in the logs of the current run (earlier runs never count) and, with a Docker healthcheck, status healthy.",
    { name: z.string() },
    (a, log) => api.containers.wait(a.name, log),
  );

  tool(
    "bc_whale_container_action",
    "start, stop, restart or remove a container.",
    { name: z.string(), action: z.enum(["start", "stop", "restart", "remove"]) },
    (a) => api.containers.action(a.name, a.action),
  );

  tool("bc_whale_container_logs", "Container logs (tail).", { name: z.string(), tail: z.number().int().optional() }, (a) =>
    api.containers.logs(a.name, a.tail ?? 200),
  );

  tool(
    "bc_whale_container_apps",
    "Apps published/installed in the container. Filter by exact app ID or name to verify a specific app without returning the full inventory.",
    {
      name: z.string(),
      appId: z.string().uuid().optional(),
      appName: z.string().min(1).optional(),
      installed: z.boolean().optional(),
    },
    (a) => api.containers.installedApps(a.name, { appId: a.appId, appName: a.appName, installed: a.installed }),
  );

  tool(
    "bc_whale_container_install_apps",
    "Publish + sync + install Microsoft apps from the container's artifact by name (testToolkit adds the standard test libraries).",
    { name: z.string(), apps: z.array(z.string()).optional(), testToolkit: z.boolean().optional() },
    (a, log) => api.containers.installApps(a.name, [...(a.apps ?? []), ...(a.testToolkit ? TEST_TOOLKIT_APPS : [])], log),
  );

  tool("bc_whale_container_license", "Import a license file into a container.", { name: z.string(), file: z.string() }, (a, log) =>
    api.containers.importLicense(a.name, a.file, log),
  );

  tool(
    "bc_whale_artifact",
    "Resolve an artifact spec (sandbox/29/de, onprem/latest/w1, ...) to the artifact URL and version.",
    { spec: z.string(), country: z.string().optional() },
    (a) => api.containers.artifact(a.spec, a.country),
  );
}
