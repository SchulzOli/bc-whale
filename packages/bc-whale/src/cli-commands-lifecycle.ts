import { Option } from "commander";
import * as api from "./api.js";
import { ctx, list, positive, program, projectsOpt, run, targetOpt, timeoutOpt } from "./cli-program.js";
import { watchChecks } from "./loop.js";

export function registerLifecycleCommands() {
  program
    .command("doctor")
    .description("check tools and prerequisites")
    .action(() => run(() => api.doctor()));
  program
    .command("info")
    .description("projects, build order, dependencies, effective config and targets")
    .action(() => run(() => api.info(ctx())));
  program
    .command("validate")
    .description("validate baseline -> persistent seed -> candidate upgrade -> data assertions on an explicitly authorized disposable target")
    .requiredOption("--baseline-repo <path>", "separate baseline repository")
    .requiredOption("-p, --projects <names>", "explicit production and test apps, no wildcards", list)
    .requiredOption("-t, --target <name>", "explicit disposable target")
    .option("--company <name>", "dedicated validation company (exclusive with --companies)")
    .option("--companies <names>", "explicit dedicated companies, comma separated; checks company-set drift", list)
    .option(
      "--baseline-package <sha256=path>",
      "hash-pinned released baseline .app; repeat for every selected production app",
      (value: string, previous: { file: string; sha256: string }[] = []) => {
        if (!/^[a-f0-9]{64}=.+$/i.test(value)) throw new Error("Expected SHA256=absolute-package-path.");
        return previous.concat({ sha256: value.slice(0, 64), file: value.slice(65) });
      },
    )
    .addOption(new Option("--fail-on <severity>", "build threshold; warnings still reported (default warning)").choices(["error", "warning"]))
    .requiredOption("--seed-codeunits <list>", "baseline seed test codeunits", list)
    .requiredOption("--seed-methods <list>", "baseline persistent seed methods", list)
    .requiredOption("--verify-codeunits <list>", "candidate verification codeunits", list)
    .requiredOption("--verify-methods <list>", "candidate data verification methods", list)
    .option("--authorized-disposable-target", "acknowledge authorization for installing fixture apps and persistent synthetic data")
    .addOption(timeoutOpt())
    .action((o) =>
      run(() =>
        api.validateLifecycle(
          ctx({
            baselineRepo: o.baselineRepo,
            projects: o.projects,
            target: o.target,
            company: o.company,
            companies: o.companies,
            baselinePackages: o.baselinePackage,
            failOn: o.failOn,
            seedCodeunits: o.seedCodeunits,
            seedMethods: o.seedMethods,
            verifyCodeunits: o.verifyCodeunits,
            verifyMethods: o.verifyMethods,
            authorizedDisposableTarget: o.authorizedDisposableTarget === true,
            timeoutMs: o.timeoutMs,
          }),
        ),
      ),
    );
  program
    .command("map")
    .description("mermaid dependency map of the repo (altool workspace map)")
    .action(() => run(() => api.map(ctx())));

  program
    .command("symbols")
    .description("download symbols for all (or selected) projects into the shared .bc-whale package cache")
    .addOption(projectsOpt())
    .option("--from-target", "download from the target server instead of global NuGet feeds")
    .addOption(targetOpt())
    .option("--force", "re-download even when cached")
    .option("--copy-to-projects", "also copy symbols into each project's .alpackages (for the VS Code AL extension)")
    .action((o) =>
      run(() => api.symbols(ctx({ projects: o.projects, fromTarget: o.fromTarget, target: o.target, force: o.force, copyToProjects: o.copyToProjects }))),
    );

  program
    .command("build")
    .alias("compile")
    .description("compile projects in dependency order (altool workspace compile) and return structured diagnostics")
    .addOption(projectsOpt())
    .option("--no-deps", "do not build in-repo dependencies of the selection")
    .option("--analyzers <list>", "CodeCop,UICop,AppSourceCop,PTECop (overrides config)", list)
    .addOption(new Option("--fail-on <level>", "fail on").choices(["none", "error", "warning"]))
    .option("--info", "include Info diagnostics (now the default)")
    .option("--no-info", "hide Info/Hidden in response only; keep the complete archive")
    .addOption(timeoutOpt())
    .option("--max-diagnostics <n>", "limit diagnostics in output", (v) => parseInt(v, 10))
    .action((o) =>
      run(() =>
        api.compile(
          ctx({
            projects: o.projects,
            includeDependencies: o.deps,
            analyzers: o.analyzers,
            failOn: o.failOn,
            includeInfo: o.info,
            maxDiagnostics: o.maxDiagnostics,
            timeoutMs: o.timeoutMs,
          }),
        ),
      ),
    );

  for (const name of ["check", "watch"]) {
    program
      .command(name)
      .description(
        name === "check"
          ? "check changed apps and their dependents; reuse only a successful unchanged check"
          : "debounced serial checks on source edits (JSON lines; Ctrl+C stops)",
      )
      .addOption(projectsOpt())
      .option("--force", "check all selected apps even when unchanged")
      .option("--analyzers <list>", "override analyzers", list)
      .addOption(new Option("--fail-on <level>").choices(["none", "error", "warning"]))
      .addOption(timeoutOpt())
      .option("--debounce-ms <n>", "watch debounce (default 300)", positive)
      .action((o) =>
        run(async () => {
          const options = ctx({ projects: o.projects, force: o.force, analyzers: o.analyzers, failOn: o.failOn, timeoutMs: o.timeoutMs });
          if (name === "check") return api.check(options);
          const root = (await api.info(options)).root;
          const controller = new AbortController();
          const stop = () => controller.abort();
          process.once("SIGINT", stop);
          process.once("SIGTERM", stop);
          try {
            await watchChecks(root, () => api.check(options), {
              signal: controller.signal,
              debounceMs: o.debounceMs,
              onResult: (r) => process.stdout.write(`${JSON.stringify(r)}\n`),
            });
          } finally {
            process.removeListener("SIGINT", stop);
            process.removeListener("SIGTERM", stop);
          }
        }),
      );
  }

  program
    .command("diagnostics")
    .description("page the complete archived diagnostics with source evidence; no compilation")
    .option("--run-id <id>", "specific build run; default latest")
    .option("--offset <n>", "zero-based offset", Number)
    .option("--limit <n>", "page size 1..200 (default 100)", positive)
    .addOption(new Option("--severity <level>").choices(["Error", "Warning", "Info", "Hidden"]))
    .option("--project <name>", "exact app name")
    .action((o) => run(() => api.diagnostics(ctx({ runId: o.runId, offset: o.offset, limit: o.limit, severity: o.severity, project: o.project }))));

  program
    .command("publish")
    .description("publish built apps to a target in dependency order")
    .addOption(projectsOpt())
    .addOption(targetOpt())
    .option("--no-tests", "skip test apps")
    .option("--no-deps", "do not publish in-repo dependencies of the selection")
    .option("--with-deps", "first publish runtime .app files from .bc-whale/deps")
    .addOption(new Option("--schema-update-mode <mode>").choices(["Synchronize", "ForceSync", "Recreate"]))
    .option("--force-upgrade", "force upgrade without version change")
    .option("--continue-on-error", "do not stop at the first failure")
    .addOption(timeoutOpt())
    .action((o) =>
      run(() =>
        api.deploy(
          ctx({
            projects: o.projects,
            target: o.target,
            includeTests: o.tests,
            includeDependencies: o.deps,
            withDeps: o.withDeps,
            schemaUpdateMode: o.schemaUpdateMode,
            forceUpgrade: o.forceUpgrade,
            stopOnError: !o.continueOnError,
            timeoutMs: o.timeoutMs,
          }),
        ),
      ),
    );

  program
    .command("test")
    .description("compile gate (incremental by default), then tests per codeunit under one total deadline; never publishes")
    .addOption(projectsOpt())
    .addOption(targetOpt())
    .option("-c, --codeunits <list>", "codeunit ids or names, wildcards allowed", list)
    .option("-m, --methods <list>", "test method names, wildcards allowed", list)
    .option("--company <name>", "company to run in")
    .addOption(new Option("--batch <mode>", "codeunit (default): one runtests call per codeunit; app: one call per test app").choices(["codeunit", "app"]))
    .addOption(new Option("--coverage <kind>").choices(["none", "procedure", "line", "all"]))
    .addOption(new Option("--build <mode>", "compile gate: incremental (default), fresh or skip").choices(["incremental", "fresh", "skip"]))
    .option("--timeout-ms <n>", "total deadline for build, discovery and all test apps (default 600000)", positive)
    .action(async (o) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      process.once("SIGINT", abort);
      process.once("SIGTERM", abort);
      try {
        await run(() =>
          api.test(
            ctx({
              projects: o.projects,
              target: o.target,
              codeunits: o.codeunits,
              methods: o.methods,
              company: o.company,
              batch: o.batch,
              coverage: o.coverage,
              build: o.build,
              timeoutMs: o.timeoutMs,
              signal: controller.signal,
            }),
          ),
        );
      } finally {
        process.removeListener("SIGINT", abort);
        process.removeListener("SIGTERM", abort);
      }
    });

  program
    .command("cycle")
    .description("inner dev loop: symbols -> build -> [deps] -> publish -> test (stops at first failure)")
    .addOption(projectsOpt())
    .addOption(targetOpt())
    .option("--steps <list>", "subset of symbols,build,deps,publish,test", list)
    .option("-c, --codeunits <list>", "test codeunits filter", list)
    .option("-m, --methods <list>", "test methods filter", list)
    .option("--company <name>", "company for the test step (default: the target's company)")
    .addOption(new Option("--batch <mode>", "codeunit (default): one runtests call per codeunit; app: one call per test app").choices(["codeunit", "app"]))
    .option("--force-symbols", "refresh symbols")
    .option("--incremental", "use successful content-hash checks for build; publish/tests still run")
    .addOption(timeoutOpt())
    .addOption(new Option("--fail-on <level>").choices(["none", "error", "warning"]))
    .addOption(new Option("--schema-update-mode <mode>").choices(["Synchronize", "ForceSync", "Recreate"]))
    .action((o) =>
      run(() =>
        api.cycle(
          ctx({
            projects: o.projects,
            target: o.target,
            steps: o.steps,
            codeunits: o.codeunits,
            methods: o.methods,
            company: o.company,
            batch: o.batch,
            forceSymbols: o.forceSymbols,
            failOn: o.failOn,
            schemaUpdateMode: o.schemaUpdateMode,
            incremental: o.incremental,
            timeoutMs: o.timeoutMs,
          }),
        ),
      ),
    );

  program
    .command("deps")
    .description("install missing dependencies + test toolkit on the target (docker: from the BC artifact; cloud: AppSource apps)")
    .addOption(projectsOpt())
    .addOption(targetOpt())
    .option("--toolkit", "force test toolkit installation")
    .option("--apps <names>", "additional Microsoft app names", list)
    .action((o) => run(() => api.deps(ctx({ projects: o.projects, target: o.target, testToolkit: o.toolkit, apps: o.apps }))));

  program
    .command("version")
    .description("bump or set app versions; keeps in-repo dependency versions consistent (formatting preserved)")
    .addOption(projectsOpt())
    .addOption(new Option("--bump <part>").choices(["major", "minor", "build", "revision"]))
    .option("--set <version>", "exact 4-part version")
    .option("--application <version>", "also set application (and platform major)")
    .option("--dry-run", "only show changes")
    .action((o) => run(() => api.version(ctx({ projects: o.projects, bump: o.bump, set: o.set, application: o.application, dryRun: o.dryRun }))));

  program
    .command("launch")
    .description("write a 'bc-whale: <target>' configuration into every project's .vscode/launch.json")
    .addOption(projectsOpt())
    .addOption(targetOpt())
    .action((o) => run(() => api.launch(ctx({ projects: o.projects, target: o.target }))));
}
