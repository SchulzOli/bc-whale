import { Option } from "commander";
import * as api from "./api.js";
import { ctx, program, run } from "./cli-program.js";

export function registerCloudCommands() {
  const cloudCmd = program
    .command("cloud")
    .description("BC online environments via the admin center API (token: az login / BC_ACCESS_TOKEN / client credentials)");
  const tenantOpt = () => new Option("--tenant <tenant>", "AAD tenant");
  cloudCmd
    .command("list")
    .addOption(tenantOpt())
    .action((o) => run(() => api.cloud.listEnvironments({ tenant: o.tenant })));
  cloudCmd
    .command("create <name>")
    .addOption(tenantOpt())
    .requiredOption("--country <code>", "country code, e.g. DE")
    .option("--version <v>", "application version")
    .option("--ring <ring>", "ring name (PREVIEW, ...)")
    .option("--register", "register as target (user scope)")
    .action((name, o) =>
      run(async () => {
        const r = await api.cloud.createEnvironment(name, { tenant: o.tenant, countryCode: o.country, applicationVersion: o.version, ringName: o.ring });
        if (o.register)
          api.targetAdd(ctx({ name, target: { type: "cloud", environmentName: name, environmentType: "Sandbox", ...(o.tenant ? { tenant: o.tenant } : {}) } }));
        return r;
      }),
    );
  cloudCmd
    .command("copy <source> <target>")
    .addOption(tenantOpt())
    .action((s, t, o) => run(() => api.cloud.copyEnvironment(s, t, { tenant: o.tenant })));
  cloudCmd
    .command("delete <name>")
    .addOption(tenantOpt())
    .action((n, o) => run(() => api.cloud.deleteEnvironment(n, { tenant: o.tenant })));
  cloudCmd
    .command("operations <name>")
    .addOption(tenantOpt())
    .action((n, o) => run(() => api.cloud.operations(n, { tenant: o.tenant })));
  cloudCmd
    .command("apps <name>")
    .addOption(tenantOpt())
    .action((n, o) => run(() => api.cloud.listApps(n, { tenant: o.tenant })));
  cloudCmd
    .command("install <name> <appId>")
    .addOption(tenantOpt())
    .option("--version <v>")
    .action((n, id, o) => run(() => api.cloud.installApp(n, id, { tenant: o.tenant, version: o.version })));
}
