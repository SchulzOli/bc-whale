import { Option } from "commander";
import * as api from "./api.js";
import { ctx, program, promptHidden, run } from "./cli-program.js";
import { TEST_TOOLKIT_APPS } from "./docker.js";

export function registerContainerCommands() {
  const container = program.command("container").description("local BC docker containers using the generic image directly (no BcContainerHelper)");
  container.command("list").action(() => run(() => api.containers.list()));
  container
    .command("create <name>")
    .requiredOption("-a, --artifact <spec>", "sandbox/29/de | onprem/latest/w1 | 29.0.54011.55816/de | full artifact URL")
    .option("--country <code>", "default country when spec has none", "w1")
    .option("--user <name>", "admin user", "admin")
    .option("--password-env <var>", "env var holding the password (default: generated and stored with DPAPI)")
    .addOption(new Option("--auth <auth>").choices(["NavUserPassword", "Windows"]).default("NavUserPassword"))
    .option("--memory <size>", "memory limit", "8G")
    .option("--image <image>", "generic image (default matches host OS)")
    .addOption(new Option("--isolation <mode>").choices(["process", "hyperv"]))
    .option("--license <file>", "license file (.bclicense/.flf)")
    .option("--publish-ports", "map 80/7048/7049/7085/7086 to localhost")
    .option("--replace", "replace an existing container with the same name")
    .option("--no-wait", "return right after docker run")
    .option("--default", "register as default target")
    .action((name, o) =>
      run(() =>
        api.containers.create({
          name,
          artifact: o.artifact,
          country: o.country,
          username: o.user,
          password: o.passwordEnv ? process.env[o.passwordEnv] : undefined,
          auth: o.auth,
          memory: o.memory,
          image: o.image,
          isolation: o.isolation,
          licenseFile: o.license,
          publishPorts: o.publishPorts,
          replace: o.replace,
          wait: o.wait,
          makeDefault: o.default,
          repo: program.opts().repo,
          log: ctx().log,
        }),
      ),
    );
  for (const action of ["start", "stop", "restart", "remove"] as const)
    container.command(`${action} <name>`).action((name) => run(() => api.containers.action(name, action)));
  container
    .command("wait <name>")
    .description("wait until the container is ready")
    .action((name) => run(() => api.containers.wait(name, ctx().log)));
  container
    .command("logs <name>")
    .option("--tail <n>", "lines", (v) => parseInt(v, 10), 200)
    .action((name, o) =>
      run(async () => {
        process.stdout.write(`${await api.containers.logs(name, o.tail)}\n`);
      }),
    );
  container
    .command("apps <name>")
    .description("published and installed apps")
    .option("--app-id <id>", "filter by exact app ID")
    .option("--app-name <name>", "filter by exact app name")
    .option("--installed", "only installed apps")
    .action((name, o) => run(() => api.containers.installedApps(name, { appId: o.appId, appName: o.appName, installed: o.installed })));
  container
    .command("install-apps <name> [apps...]")
    .description("publish+install Microsoft apps from the container's artifact by name")
    .option("--toolkit", "add the standard test toolkit apps")
    .action((name, apps: string[], o) => run(() => api.containers.installApps(name, [...apps, ...(o.toolkit ? TEST_TOOLKIT_APPS : [])], ctx().log)));
  container.command("license <name> <file>").action((name, file) => run(() => api.containers.importLicense(name, file, ctx().log)));
  container
    .command("credential <name>")
    .description("store the credential for an existing container (DPAPI)")
    .requiredOption("--user <name>")
    .option("--password-env <var>", "env var holding the password; otherwise prompted")
    .action((name, o) =>
      run(async () => api.containers.setCredential(name, o.user, o.passwordEnv ? (process.env[o.passwordEnv] ?? "") : await promptHidden("Password: "))),
    );
  container
    .command("artifact <spec>")
    .description("resolve an artifact spec to a URL")
    .option("--country <code>", "default country", "w1")
    .action((spec, o) => run(() => api.containers.artifact(spec, o.country)));
}
