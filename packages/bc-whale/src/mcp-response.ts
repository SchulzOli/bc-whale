export const MAX_TEXT = 60_000;

function truncate(text: string) {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n... [truncated ${text.length - MAX_TEXT} chars]` : text;
}

export interface ToolResponse {
  content: { type: "text"; text: string }[];
  isError: boolean;
}

/**
 * Turn a tool result into an MCP response that stays within the response limit.
 * Oversized build results keep as many diagnostics as fit; any other oversized result
 * is replaced by a short pointer to the archived result/report files instead of cut-off JSON;
 * it keeps the real succeeded value so a passed test run is not reported as a failure.
 */
export function toolResponse(name: string, result: any): ToolResponse {
  let text = typeof result === "string" ? result : JSON.stringify(result ?? { ok: true });
  if (name === "bc_whale_build" && text.length > MAX_TEXT && Array.isArray(result?.diagnostics)) {
    const diagnostics = result.diagnostics;
    const preview = { ...result, diagnostics: [], omittedDiagnostics: result.omittedDiagnostics + diagnostics.length };
    if (JSON.stringify(preview).length > MAX_TEXT && preview.diagnosticChanges) {
      const { added, resolved, unchanged } = preview.diagnosticChanges;
      preview.diagnosticChanges = { addedCount: added.length, resolvedCount: resolved.length, unchanged, idsOmitted: true };
    }
    let low = 0,
      high = diagnostics.length;
    while (low < high) {
      const count = Math.ceil((low + high) / 2);
      preview.diagnostics = diagnostics.slice(0, count);
      preview.omittedDiagnostics = result.omittedDiagnostics + diagnostics.length - count;
      if (JSON.stringify(preview).length <= MAX_TEXT) low = count;
      else high = count - 1;
    }
    preview.diagnostics = diagnostics.slice(0, low);
    preview.omittedDiagnostics = result.omittedDiagnostics + diagnostics.length - low;
    text = JSON.stringify(preview);
  }
  if (typeof result !== "string" && text.length > MAX_TEXT) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            succeeded: result?.succeeded,
            responseTruncated: true,
            error: "Response too large; read the result or report files locally. For build diagnostics use bc_whale_diagnostics with a smaller limit.",
            id: result?.id,
            runId: result?.runId ?? result?.build?.runId,
            resultFiles: Array.isArray(result?.projects) ? result.projects.map((p: any) => p?.resultFile).filter(Boolean) : undefined,
            reportFile: result?.reportFile ?? result?.analysis?.reportFile ?? result?.build?.reportFile ?? result?.baseline?.reportFile,
          }),
        },
      ],
      isError: result?.succeeded !== true,
    };
  }
  return { content: [{ type: "text", text: truncate(text) }], isError: result?.succeeded === false || result?.ok === false };
}

export function errorResponse(error: any): ToolResponse {
  return { content: [{ type: "text", text: `error: ${error?.message ?? error}` }], isError: true };
}
