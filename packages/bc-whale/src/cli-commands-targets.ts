import { Option } from "commander";
import * as api from "./api.js";
import { ctx, program, run } from "./cli-program.js";
import type { Target } from "./config.js";

export function registerTargetCommands() {
  const target = program.command("target").description("manage deployment targets (docker container, BC online sandbox, on-prem server)");
  target.command("list").action(() => run(async () => (await api.info(ctx())).targets));
  target
    .command("add <name>")
    .option("--docker <container>", "local BC container")
    .option("--cloud <environmentName>", "BC online environment")
    .option("--production", "cloud environment type Production (default Sandbox)")
    .option("--tenant <tenant>", "AAD tenant id/domain")
    .option("--onprem <server>", "on-prem server url, e.g. http://bcserver")
    .option("--instance <name>", "server instance", "BC")
    .option("--port <port>", "dev endpoint port", (v) => parseInt(v, 10))
    .addOption(new Option("--auth <auth>").choices(["Windows", "UserPassword", "AAD"]))
    .option("--user <name>", "username (UserPassword)")
    .option("--password-env <var>", "env var holding the password")
    .option("--company <name>", "company used for tests")
    .addOption(new Option("--scope <scope>", "where to store the target").choices(["user", "repo"]).default("user"))
    .option("--default", "make it the default target")
    .action((name, o) =>
      run(() => {
        let t: Target;
        if (o.docker) t = { type: "docker", container: o.docker };
        else if (o.cloud)
          t = { type: "cloud", environmentName: o.cloud, environmentType: o.production ? "Production" : "Sandbox", ...(o.tenant ? { tenant: o.tenant } : {}) };
        else if (o.onprem)
          t = {
            type: "onprem",
            server: o.onprem,
            serverInstance: o.instance,
            ...(o.port ? { port: o.port } : {}),
            authentication: o.auth ?? "UserPassword",
            ...(o.user ? { username: o.user } : {}),
            ...(o.passwordEnv ? { passwordEnv: o.passwordEnv } : {}),
            ...(o.tenant ? { tenant: o.tenant } : {}),
          };
        else throw new Error("Specify --docker, --cloud or --onprem");
        if (o.company) t.company = o.company;
        return api.targetAdd(ctx({ name, target: t, scope: o.scope, makeDefault: o.default }));
      }),
    );
  target
    .command("remove <name>")
    .addOption(new Option("--scope <scope>").choices(["user", "repo"]).default("user"))
    .action((name, o) => run(() => api.targetRemove(ctx({ name, scope: o.scope }))));
  target
    .command("check [name]")
    .description("resolve a target to its connection (validates container/credentials)")
    .action((name) => run(() => api.targetCheck(ctx({ target: name }))));
}
