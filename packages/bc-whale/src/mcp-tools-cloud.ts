import { z } from "zod";
import * as api from "./api.js";
import { repo, tool } from "./mcp-server.js";

export function registerCloudTools() {
  const tenant = z.string().optional().describe("AAD tenant id or domain");

  tool("bc_whale_cloud_environments", "List BC online environments (admin center API).", { tenant }, (a) => api.cloud.listEnvironments(a));
  tool(
    "bc_whale_cloud_create",
    "Create a BC online sandbox environment. Optionally register it as target.",
    {
      tenant,
      name: z.string(),
      countryCode: z.string(),
      applicationVersion: z.string().optional(),
      ringName: z.string().optional(),
      registerTarget: z.boolean().optional(),
      repo,
    },
    async (a) => {
      const r = await api.cloud.createEnvironment(a.name, a);
      if (a.registerTarget)
        api.targetAdd({
          repo: a.repo,
          name: a.name,
          target: { type: "cloud", environmentName: a.name, environmentType: "Sandbox", ...(a.tenant ? { tenant: a.tenant } : {}) },
        });
      return r;
    },
  );
  tool("bc_whale_cloud_copy", "Copy an environment to a new sandbox.", { tenant, source: z.string(), target: z.string() }, (a) =>
    api.cloud.copyEnvironment(a.source, a.target, a),
  );
  tool("bc_whale_cloud_delete", "Delete an environment.", { tenant, name: z.string() }, (a) => api.cloud.deleteEnvironment(a.name, a));
  tool("bc_whale_cloud_operations", "Environment operations (create/copy/update status).", { tenant, name: z.string() }, (a) =>
    api.cloud.operations(a.name, a),
  );
  tool("bc_whale_cloud_apps", "Apps installed in an environment.", { tenant, name: z.string() }, (a) => api.cloud.listApps(a.name, a));
  tool(
    "bc_whale_cloud_install_app",
    "Install an AppSource app into an environment.",
    { tenant, name: z.string(), appId: z.string(), version: z.string().optional() },
    (a) => api.cloud.installApp(a.name, a.appId, a),
  );
}
