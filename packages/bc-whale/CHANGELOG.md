# Changelog

## Unreleased

- Incremental checks no longer hash targets, the default target or the config files themselves: adding a target or
  setting its company keeps a successful build valid. Build settings in those files (analyzers, ruleset, failOn, ...)
  still invalidate it.
- `publish`/`cycle` on container targets skip apps when the target runs the same version and the app file is
  byte-identical to the one last published there (`.bc-whale/publish-state`). This saves republishing unchanged
  dependencies, and an incremental cycle without changes no longer fails with "duplicate package ID".
- `container wait` also waits until the dev endpoint answers HTTP: after "Ready for connections!" the service tier
  can load app metadata for minutes, and altool failed meanwhile with "Handshake was canceled".
- `test` stops after 3 codeunits in a row that return no test outcome at all (server not reached or not ready),
  instead of failing every remaining codeunit one by one. The message carries altool's own reason, such as
  "401 (Unauthorized)", instead of the tail of its JSON output.
- `container wait` probes Windows-auth containers with the current user's Windows credentials (Windows hosts):
  such a server answers "401 Negotiate" both when ready and while it still refuses logins.
- `test` and `cycle` accept `batch: "app"`: one runtests call per test app instead of one per codeunit, so
  connection and login are paid once. Useful on slow networks; the default stays per codeunit.
- `cycle` accepts `company` for its test step (default: the target's company).

## 0.4.0

- Register MCP servers for Claude Code: `--host claude` (user `~/.claude.json`, honours `CLAUDE_CONFIG_DIR`)
  and `--host claude-repo` (the repo's `.mcp.json`), for `mcp register` and `debug register`.
- `container wait` reads only the logs of the current container run and requires a healthy Docker healthcheck,
  so a restarted container is no longer reported ready from an earlier run's log line.
- A cancelled background job answers `status: "cancelled"` instead of the partial, failed-looking build result.
- Incremental checks and bugfix baselines ignore files that never reach the compiler: `.vscode/launch.json`,
  `.vscode/mcp.json`, Markdown, and the repo-level `.github`, `.vscode` and `docs` folders. Running
  `launch` or `debug register` no longer invalidates a fix session.
- Publish preflight on container targets: an app whose `application` is newer than the container's BC version
  is blocked with a clear message; in-repo dependencies already installed in the same or a newer version are skipped;
  a selected app with a newer installed version is blocked before altool runs.
- `test` reports `versionWarnings` when the target runs another version of an in-repo app than the local source.
- PowerShell errors from containers and `az` are decoded from CLIXML; container errors keep only the message.
- `graph query` pages its items (`offset`, `limit`; MCP default 100, `count` stays the total).
- MCP `codeunits` (test, cycle, fix, validate) accept numeric ids as well as strings.

## 0.3.2

- Keep large MCP build responses within the response limit without reporting successful builds as failures.
  Complete diagnostics remain available in the archived report.

## 0.3.1

- Find Arthurvdv.alcops-managed analyzers in the selected AL extension's `bin`
  and `bin/Analyzers`, including platform-specific compiler layouts.
- Filter container app inventories by exact app ID, name and installation state
  through CLI and MCP. Missing inventory output is an explicit error.
- Document the scoped initialization/publish workflow for existing containers.
  Configured analyzers remain mandatory; no deployment bypass is added.

## 0.3.0

- Upgrade validation accepts hash-pinned released baseline production packages;
  only baseline test fixtures are rebuilt, preserving authentic release bytes.
- Explicit multi-company seed/verify runs detect company-set drift. An optional
  `failOn: error` retains warnings; the default warning gate remains strict.
- CLI/MCP expose the same inputs and retain package/diagnostic/per-company evidence.
  AL developer guidance favors disposable runtime checks before repeated CI runs.
- Existing source-baseline and single-company calls remain supported. No live BC
  upgrade acceptance is implied by synthetic tests. Roll back by reinstalling
  0.2.1; previously generated validation evidence remains local and unchanged.

## 0.2.1

- `mcp register --host copilot` respects `COPILOT_HOME`.

## 0.2.0

- Call graph: `graph build|query|export` CLI and MCP tools `bc_whale_graph_build`, `bc_whale_graph_query`
  and `bc_whale_graph_export` on top of `altool graph` (cached per project selection, rebuilt on source change).

## 0.1.0

- Initial open-source release of bc-whale (formerly an internal AL dev-loop tool).
- MCP server id `bc_whale`, tools `bc_whale_*`, CLI `bc-whale`, environment variables `BC_WHALE_*`,
  repository configuration in `.bc-whale/` and `bc-whale.json`.
- Distributed as an Agent Plugins 1.0 plugin with a portable bundled runtime, the `al-developer`
  agent and the `bc-whale-bugfix` skill.
