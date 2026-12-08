import { randomUUID } from "node:crypto";
import type { Logger } from "./exec.js";

export type JobStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface Job {
  id: string;
  tool: string;
  startedAt: number;
  finishedAt?: number;
  status: JobStatus;
  result?: unknown;
  error?: string;
  recentLog: string[];
  controller: AbortController;
  done: Promise<void>;
}

const RECENT_LINES = 15;
const KEEP_FINISHED_MS = 2 * 60 * 60 * 1000;
const jobs = new Map<string, Job>();

/** Default time a tool call waits for its job before answering "running"; below common MCP client request timeouts (60 s). */
export function defaultWaitMs(): number {
  const fromEnv = Number(process.env.BC_WHALE_MCP_WAIT_MS);
  return Number.isInteger(fromEnv) && fromEnv > 0 ? fromEnv : 45_000;
}

/** Requested waits are capped so a call answers before the client's request timeout (MCP SDK default 60 s). */
export function effectiveWaitMs(requested: number | undefined): number {
  return Math.min(requested ?? defaultWaitMs(), Math.max(defaultWaitMs(), 50_000));
}

function prune() {
  const now = Date.now();
  for (const [id, job] of jobs) if (job.finishedAt && now - job.finishedAt > KEEP_FINISHED_MS) jobs.delete(id);
}

/** Start work detached from the MCP request so a client request timeout cannot kill it. */
export function startJob(tool: string, run: (log: Logger, signal: AbortSignal) => Promise<unknown>, log: Logger): Job {
  prune();
  const controller = new AbortController();
  const job = { id: randomUUID().slice(0, 8), tool, startedAt: Date.now(), status: "running", recentLog: [], controller } as unknown as Job;
  const jobLog: Logger = (line) => {
    job.recentLog.push(line.length > 300 ? `${line.slice(0, 300)}...` : line);
    if (job.recentLog.length > RECENT_LINES) job.recentLog.shift();
    log(line);
  };
  job.done = (async () => {
    try {
      job.result = await run(jobLog, controller.signal);
      const r = job.result as { succeeded?: boolean; ok?: boolean } | undefined;
      job.status = controller.signal.aborted ? "cancelled" : r?.succeeded === false || r?.ok === false ? "failed" : "succeeded";
    } catch (e) {
      job.error = e instanceof Error ? e.message : String(e);
      job.status = controller.signal.aborted ? "cancelled" : "failed";
    } finally {
      job.finishedAt = Date.now();
    }
  })();
  jobs.set(job.id, job);
  return job;
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

export function listJobs(): Job[] {
  prune();
  return [...jobs.values()];
}

/** Resolve true when the job finished within waitMs, false on timeout or when signal aborts the wait. */
export async function waitForJob(job: Job, waitMs: number, signal?: AbortSignal): Promise<boolean> {
  if (job.finishedAt) return true;
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), waitMs);
    onAbort = () => resolve(false);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([job.done.then(() => true as const), stop]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

export function jobSummary(job: Job) {
  return {
    jobId: job.id,
    tool: job.tool,
    status: job.status,
    elapsedMs: (job.finishedAt ?? Date.now()) - job.startedAt,
    error: job.error,
    recentLog: job.status === "running" ? job.recentLog : undefined,
  };
}
