import { createInterface } from "node:readline";
import { Command, Option } from "commander";
import { stderrLogger } from "./exec.js";

export const program = new Command();
program
  .name("bc-whale")
  .description("Business Central AL dev life cycle on top of altool - no BcContainerHelper.\nAll commands print JSON to stdout; progress goes to stderr.")
  .option("-r, --repo <path>", "repository (or any folder inside it); defaults to the current directory")
  .option("-q, --quiet", "suppress progress output");

export const list = (v: string, prev: string[] = []) =>
  prev.concat(
    v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

export function ctx<T extends object = object>(extra?: T) {
  const g = program.opts();
  return { repo: g.repo as string | undefined, log: g.quiet ? undefined : stderrLogger, ...(extra as T) };
}

export async function run(fn: () => Promise<unknown> | unknown) {
  try {
    const result: any = await fn();
    if (result !== undefined) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result && (result.succeeded === false || result.ok === false)) process.exitCode = 1;
  } catch (e: any) {
    process.stderr.write(`error: ${e?.message ?? e}\n`);
    process.stdout.write(`${JSON.stringify({ succeeded: false, error: e?.message ?? String(e) })}\n`);
    process.exitCode = 1;
  }
}

export function runProfile(fn: (signal: AbortSignal) => Promise<unknown>) {
  return run(async () => {
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error("Profiling cancelled by Ctrl+C."));
    process.once("SIGINT", cancel);
    try {
      return await fn(controller.signal);
    } finally {
      process.removeListener("SIGINT", cancel);
    }
  });
}

export const projectsOpt = () => new Option("-p, --projects <names>", "project names, folders, app ids or wildcards (comma separated)").argParser(list);
export const targetOpt = () => new Option("-t, --target <name>", "target name (see 'bc-whale target list'); defaults to defaultTarget");
export const positive = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new Error("Expected a positive integer");
  return n;
};
export const timeoutOpt = () => new Option("--timeout-ms <n>", "maximum duration per compiler/publish/test process (default 600000)").argParser(positive);

export function promptHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    const write = (rl as any)._writeToOutput;
    (rl as any)._writeToOutput = (s: string) => (s.includes(question) ? write.call(rl, s) : undefined);
    rl.question(question, (answer) => {
      rl.close();
      process.stderr.write("\n");
      resolve(answer);
    });
  });
}
