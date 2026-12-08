import assert from "node:assert/strict";
import { test } from "node:test";
import { errorResponse, MAX_TEXT, toolResponse } from "./mcp-response.js";

const diagnostic = (index: number) => ({
  id: `d${index}`,
  severity: "Warning",
  code: "AA0001",
  message: "x".repeat(200),
  file: `src/File${index}.al`,
  line: index,
});
const parse = (response: { content: { text: string }[] }) => JSON.parse(response.content[0].text);

test("small results are returned as JSON and failures are flagged as errors", () => {
  assert.deepEqual(toolResponse("bc_whale_info", { succeeded: true, projects: 2 }), {
    content: [{ type: "text", text: JSON.stringify({ succeeded: true, projects: 2 }) }],
    isError: false,
  });
  assert.equal(toolResponse("bc_whale_test", { succeeded: false }).isError, true);
  assert.equal(toolResponse("bc_whale_target_check", { ok: false }).isError, true);
  assert.deepEqual(parse(toolResponse("bc_whale_container_wait", undefined)), { ok: true });
  assert.deepEqual(errorResponse(new Error("boom")), { content: [{ type: "text", text: "error: boom" }], isError: true });
  assert.equal(errorResponse("plain").content[0].text, "error: plain");
});

test("plain text results are cut at the limit with a truncation note", () => {
  const short = toolResponse("bc_whale_container_logs", "ready");
  assert.deepEqual(short, { content: [{ type: "text", text: "ready" }], isError: false });
  const long = toolResponse("bc_whale_container_logs", "y".repeat(MAX_TEXT + 123));
  assert.ok(long.content[0].text.startsWith("y".repeat(MAX_TEXT)));
  assert.ok(long.content[0].text.endsWith("... [truncated 123 chars]"));
  assert.equal(long.isError, false);
});

test("a large successful build keeps as many diagnostics as fit and counts the rest as omitted", () => {
  const diagnostics = Array.from({ length: 1000 }, (_, index) => diagnostic(index));
  const result = { succeeded: true, runId: "run-1", reportFile: "report.json", diagnostics, omittedDiagnostics: 7 };
  const response = toolResponse("bc_whale_build", result);
  assert.equal(response.isError, false, "a successful build is not reported as a failure");
  assert.ok(response.content[0].text.length <= MAX_TEXT);
  const preview = parse(response);
  assert.ok(preview.diagnostics.length > 0 && preview.diagnostics.length < diagnostics.length);
  assert.deepEqual(preview.diagnostics, diagnostics.slice(0, preview.diagnostics.length), "the first diagnostics are kept in order");
  assert.equal(preview.omittedDiagnostics, 7 + diagnostics.length - preview.diagnostics.length);
  const oneMore = { ...preview, diagnostics: diagnostics.slice(0, preview.diagnostics.length + 1) };
  assert.ok(JSON.stringify(oneMore).length > MAX_TEXT, "no further diagnostic would fit");
  assert.equal(toolResponse("bc_whale_build", { ...result, succeeded: false }).isError, true);
});

test("a large build with a large diagnostic delta replaces the id lists by counts", () => {
  const ids = Array.from({ length: 4000 }, (_, index) => `diagnostic-${index}`);
  const result = {
    succeeded: true,
    diagnostics: [diagnostic(1), diagnostic(2)],
    omittedDiagnostics: 0,
    diagnosticChanges: { added: ids, resolved: ids.slice(0, 10), unchanged: 3 },
  };
  const preview = parse(toolResponse("bc_whale_build", result));
  assert.deepEqual(preview.diagnosticChanges, { addedCount: 4000, resolvedCount: 10, unchanged: 3, idsOmitted: true });
  assert.equal(preview.diagnostics.length, 2);
  assert.equal(preview.omittedDiagnostics, 0);
});

test("other oversized results point at the archived report and keep the real outcome", () => {
  const big = "z".repeat(MAX_TEXT);
  const cases = [
    { result: { id: "fix-1", reportFile: "a.json", big }, expected: { id: "fix-1", reportFile: "a.json" } },
    { result: { runId: "run-2", analysis: { reportFile: "b.json" }, big }, expected: { runId: "run-2", reportFile: "b.json" } },
    { result: { build: { runId: "run-3", reportFile: "c.json" }, big }, expected: { runId: "run-3", reportFile: "c.json" } },
    { result: { baseline: { reportFile: "d.json" }, big }, expected: { reportFile: "d.json" } },
  ];
  for (const { result, expected } of cases) {
    const response = toolResponse("bc_whale_cycle", result);
    assert.equal(response.isError, true, "an unknown outcome is not reported as success");
    const body = parse(response);
    assert.equal(body.succeeded, undefined);
    assert.equal(body.responseTruncated, true);
    assert.match(body.error, /Response too large/);
    assert.deepEqual({ id: body.id, runId: body.runId, reportFile: body.reportFile }, { id: undefined, runId: undefined, ...expected });
  }
  const build = toolResponse("bc_whale_build", { succeeded: true, reportFile: "e.json", diagnostics: [], omittedDiagnostics: 0, big });
  assert.equal(build.isError, false, "a successful build that cannot be shortened stays successful");
  assert.equal(parse(build).succeeded, true);
  const tested = toolResponse("bc_whale_test", {
    succeeded: true,
    projects: [{ name: "Tests", resultFile: "testresults/Tests.json" }],
    build: { runId: "run-4", reportFile: "diagnostics.json" },
    big,
  });
  assert.equal(tested.isError, false, "passed tests are not reported as failed because the response is large");
  assert.deepEqual(parse(tested).resultFiles, ["testresults/Tests.json"]);
});
