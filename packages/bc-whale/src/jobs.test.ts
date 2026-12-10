import assert from "node:assert/strict";
import { test } from "node:test";
import { silentLogger } from "./exec.js";
import { startJob, waitForJob } from "./jobs.js";
import { finishedResponse } from "./mcp-server.js";

test("a cancelled job answers status cancelled instead of its partial failed result", async () => {
  const job = startJob(
    "bc_whale_cycle",
    (log, signal) =>
      new Promise((resolve) => {
        log("compiling");
        // A killed altool run surfaces as a broken build result, like "Unexpected end of JSON input".
        signal.addEventListener("abort", () => resolve({ succeeded: false, output: "Unexpected end of JSON input" }), { once: true });
      }),
    silentLogger,
  );
  job.controller.abort();
  assert.equal(await waitForJob(job, 1000), true);
  assert.equal(job.status, "cancelled");
  const response = finishedResponse(job, true);
  const body = JSON.parse(response.content[0].text);
  assert.equal(response.isError, false);
  assert.equal(body.status, "cancelled");
  assert.equal(body.jobId, job.id);
  assert.equal(body.output, undefined);
  assert.deepEqual(body.recentLog, ["compiling"]);
});

test("a finished job keeps its result", async () => {
  const job = startJob("bc_whale_build", async () => ({ succeeded: true }), silentLogger);
  await waitForJob(job, 1000);
  assert.deepEqual(JSON.parse(finishedResponse(job, true).content[0].text), { jobId: job.id, succeeded: true });
});

test("codeunit ids are accepted as numbers or strings and passed on as strings", async () => {
  const { codeunitIds } = await import("./mcp-server.js");
  assert.deepEqual(codeunitIds.parse([5607478, "BET*"]), ["5607478", "BET*"]);
  assert.throws(() => codeunitIds.parse([""]));
});
