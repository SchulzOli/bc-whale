import { spawn } from "node:child_process";
import { resolveAltool } from "./altool.js";
import * as api from "./api.js";
import { MCP_HOSTS } from "./api-hosts.js";
import { ctx, list, program, run } from "./cli-program.js";

export function registerIntegrationCommands() {
  program
    .command("auth <action>")
    .description("login|logout - altool token cache for BC online (used by symbols/publish/test against cloud targets)")
    .option("--tenant <tenant>")
    .option("--environment-name <name>")
    .option("--device-code", "device code flow")
    .action((action, o) =>
      run(async () => {
        const args = ["auth", action];
        if (o.tenant) args.push("--tenant", o.tenant);
        if (o.environmentName) args.push("--environmentname", o.environmentName);
        if (o.deviceCode) args.push("--devicecode");
        return api.altoolRaw(ctx({ args }));
      }),
    );

  const mcp = program.command("mcp").description("MCP integration");
  mcp
    .command("register")
    .description("register bc-whale and optionally official AL, Business Central, Azure DevOps or Microsoft Graph MCP servers")
    .option("--host <hosts>", MCP_HOSTS.join(","), list)
    .option("--almcp", "also register the official AL MCP server for the repo")
    .option("--name <name>", "name of the AL MCP entry")
    .option("--business-central", "also register the Business Central online data MCP server")
    .option("--bc-tenant <tenant>", "pin the Business Central tenant id")
    .option("--bc-environment <name>", "pin the Business Central environment")
    .option("--bc-company <name>", "pin the Business Central company")
    .option("--bc-configuration <name>", "pin the Business Central MCP configuration")
    .option("--azure-devops <organization>", "also register the remote Azure DevOps MCP server for an organization")
    .option("--graph-enterprise", "also register the Microsoft Graph Enterprise MCP server (preview)")
    .action((o) =>
      run(() =>
        api.registerMcp(
          ctx({
            hosts: o.host,
            almcp: o.almcp,
            name: o.name,
            businessCentral: o.businessCentral
              ? {
                  tenantId: o.bcTenant,
                  environmentName: o.bcEnvironment,
                  company: o.bcCompany,
                  configurationName: o.bcConfiguration,
                }
              : undefined,
            azureDevOpsOrganization: o.azureDevops,
            graphEnterprise: o.graphEnterprise,
          }) as any,
        ),
      ),
    );
  mcp
    .command("serve")
    .description("run the bc-whale MCP server on stdio")
    .action(async () => {
      await import("./mcp.js");
    });

  program
    .command("almcp")
    .description("start the official AL MCP server (stdio) for all projects of the repo, using the newest altool and the .bc-whale package cache")
    .action(async () => {
      const tool = await resolveAltool();
      const { args, cwd } = api.almcpArgs(program.opts().repo ?? process.cwd());
      const child = spawn(tool.path, args, { cwd, stdio: "inherit", windowsHide: true });
      child.on("exit", (code) => process.exit(code ?? 0));
    });

  program
    .command("altool")
    .description("run altool with raw arguments (escape hatch), e.g. bc-whale altool -- doc build ...")
    .argument("[args...]")
    .allowUnknownOption()
    .action((args: string[]) => run(() => api.altoolRaw(ctx({ args }))));
}
