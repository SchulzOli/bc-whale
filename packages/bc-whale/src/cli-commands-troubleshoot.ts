import { spawn } from "node:child_process";
import { Option } from "commander";
import * as api from "./api.js";
import { MCP_HOSTS } from "./api-hosts.js";
import { ctx, list, positive, program, projectsOpt, run, runProfile, targetOpt } from "./cli-program.js";
import { mergeEnv } from "./exec.js";

export function registerTroubleshootCommands() {
  const analyzers = program.command("analyzers").description("resolve and provision all configured custom analyzers");
  analyzers.command("status").action(() => run(() => api.analyzers(ctx())));
  analyzers
    .command("prepare")
    .requiredOption("--source <folder>", "trusted local ALCops suite folder, including companion DLLs")
    .action((o) => run(() => api.analyzers(ctx({ source: o.source }))));
  const fix = program.command("fix").description("record reproduced bug and verify an agent's source correction");
  fix
    .command("start")
    .requiredOption("--issue <text>", "concrete symptom")
    .addOption(projectsOpt())
    .addOption(targetOpt())
    .option("--codeunits <list>", "regression test codeunits", list)
    .option("--methods <list>", "regression test methods", list)
    .action((o) => run(() => api.fixStart(ctx({ issue: o.issue, projects: o.projects ?? [], target: o.target, codeunits: o.codeunits, methods: o.methods }))));
  fix.command("verify <id>").action((id) => run(() => api.fixVerify(ctx({ id }))));
  const debug = program.command("debug").description("official AL snapshot debugging and CPU profiling MCP proxies");
  debug
    .command("register")
    .requiredOption("--target <name>", "explicit troubleshooting target")
    .option("--host <hosts>", MCP_HOSTS.join(","), list)
    .option("--api-port <n>", "API/OData MCP port, not dev port", positive)
    .option("--allow-production", "explicitly permit production troubleshooting")
    .action((o) => run(() => api.registerTroubleshooting(ctx({ target: o.target, hosts: o.host, apiPort: o.apiPort, allowProduction: o.allowProduction }))));
  debug
    .command("proxy")
    .requiredOption("--target <name>", "explicit target")
    .addOption(new Option("--kind <kind>").choices(["profile", "snapshot"]).makeOptionMandatory())
    .option("--api-port <n>", "API/OData MCP port", positive)
    .option("--allow-production", "permit production")
    .action(async (o) => {
      try {
        const proxy = await api.troubleshootingProxy(ctx({ target: o.target, kind: o.kind, apiPort: o.apiPort, allowProduction: o.allowProduction }));
        const child = spawn(proxy.command, proxy.args, { cwd: proxy.cwd, env: mergeEnv(proxy.env), stdio: "inherit", windowsHide: true });
        child.on("error", (e) => {
          process.stderr.write(`${e.message}\n`);
          process.exitCode = 1;
        });
        child.on("exit", (code) => {
          process.exitCode = code ?? 1;
        });
      } catch (e) {
        process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
        process.exitCode = 1;
      }
    });

  const profile = program.command("profile").description("schedule, collect and locally analyze official AL CPU profiles");
  const profileTimeout = (defaultValue: number) =>
    new Option("--timeout-ms <n>", "total proxy-operation deadline; cleanup may take up to 6s").argParser(positive).default(defaultValue);
  profile
    .command("schedule")
    .requiredOption("-t, --target <name>", "explicit authorized target")
    .requiredOption("--session-id <n>", "actual Business Central NST session id", positive)
    .option("--authorized-session", "acknowledge authorization to profile this session")
    .option("--duration-seconds <n>", "capture window, 1..3600 seconds", positive)
    .option("--sampling-interval-ms <n>", "50, 100 or 150 milliseconds", positive)
    .option("--profile-creation-threshold-ms <n>", "minimum activity duration, default 200ms", Number)
    .option("--description <text>", "schedule label, maximum 200 characters")
    .option("--api-port <n>", "API/OData MCP port, never development port 7049", positive)
    .option("--allow-production", "explicitly permit production capture")
    .addOption(profileTimeout(60_000))
    .action((o) =>
      runProfile((signal) =>
        api.profileSchedule(
          ctx({
            target: o.target,
            sessionId: o.sessionId,
            authorizedSession: o.authorizedSession === true,
            durationSeconds: o.durationSeconds,
            samplingIntervalMs: o.samplingIntervalMs,
            profileCreationThresholdMs: o.profileCreationThresholdMs,
            description: o.description,
            apiPort: o.apiPort,
            allowProduction: o.allowProduction,
            timeoutMs: o.timeoutMs,
            signal,
          }),
        ),
      ),
    );
  profile
    .command("collect <id>")
    .description("stop and collect an existing capture; retry delayed empty results on the SAME schedule")
    .option("--allow-production", "explicitly permit collection from production")
    .addOption(profileTimeout(180_000))
    .action((id, o) => runProfile((signal) => api.profileCollect(ctx({ id, allowProduction: o.allowProduction, timeoutMs: o.timeoutMs, signal }))));
  profile
    .command("analyze <file>")
    .description("analyze a local ZIP or .alcpuprofile without connecting to BC")
    .option("--top <n>", "hotspots per activity, 1..50", positive)
    .option("--report-file <path>", "JSON report; default <input>.analysis.json")
    .addOption(profileTimeout(60_000))
    .action((file, o) => runProfile((signal) => api.profileAnalyze({ file, top: o.top, reportFile: o.reportFile, timeoutMs: o.timeoutMs, signal })));
}
