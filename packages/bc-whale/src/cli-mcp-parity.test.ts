import assert from "node:assert/strict";
import { test } from "node:test";
import type { Command } from "commander";
import { registerAllCommands } from "./cli-commands.js";
import { program } from "./cli-program.js";
import { registeredTools } from "./mcp-server.js";
import { registerAllTools } from "./mcp-tools.js";

/** Every MCP tool and the CLI command(s) that offer the same operation. */
const PARITY: Record<string, string[]> = {
  bc_whale_doctor: ["doctor"],
  bc_whale_validate: ["validate"],
  bc_whale_analyzers: ["analyzers status", "analyzers prepare"],
  bc_whale_fix_start: ["fix start"],
  bc_whale_fix_verify: ["fix verify"],
  bc_whale_debug_register: ["debug register"],
  bc_whale_profile_schedule: ["profile schedule"],
  bc_whale_profile_collect: ["profile collect"],
  bc_whale_profile_analyze: ["profile analyze"],
  bc_whale_info: ["info"],
  bc_whale_symbols: ["symbols"],
  bc_whale_build: ["build"],
  bc_whale_check: ["check"],
  bc_whale_diagnostics: ["diagnostics"],
  bc_whale_publish: ["publish"],
  bc_whale_test: ["test"],
  bc_whale_cycle: ["cycle"],
  bc_whale_deps: ["deps"],
  bc_whale_version: ["version"],
  bc_whale_launch: ["launch"],
  bc_whale_map: ["map"],
  bc_whale_altool: ["altool"],
  bc_whale_graph_build: ["graph build"],
  bc_whale_graph_query: ["graph query"],
  bc_whale_graph_export: ["graph export"],
  bc_whale_target_list: ["target list"],
  bc_whale_target_add: ["target add"],
  bc_whale_target_remove: ["target remove"],
  bc_whale_target_check: ["target check"],
  bc_whale_container_list: ["container list"],
  bc_whale_container_create: ["container create"],
  bc_whale_container_wait: ["container wait"],
  bc_whale_container_action: ["container start", "container stop", "container restart", "container remove"],
  bc_whale_container_logs: ["container logs"],
  bc_whale_container_apps: ["container apps"],
  bc_whale_container_install_apps: ["container install-apps"],
  bc_whale_container_license: ["container license"],
  bc_whale_artifact: ["container artifact"],
  bc_whale_cloud_environments: ["cloud list"],
  bc_whale_cloud_create: ["cloud create"],
  bc_whale_cloud_copy: ["cloud copy"],
  bc_whale_cloud_delete: ["cloud delete"],
  bc_whale_cloud_operations: ["cloud operations"],
  bc_whale_cloud_apps: ["cloud apps"],
  bc_whale_cloud_install_app: ["cloud install"],
};

/** MCP tools that deliberately have no CLI command: the CLI runs long operations in the foreground. */
const MCP_ONLY = ["bc_whale_job"];

/** CLI commands that deliberately have no MCP tool: interactive, long-running or host integration. */
const CLI_ONLY = ["watch", "debug proxy", "container credential", "auth", "mcp register", "mcp serve", "almcp"];

function leaves(command: Command, path: string[] = []): string[] {
  return command.commands.flatMap((child) => {
    const next = [...path, child.name()];
    return child.commands.length ? leaves(child, next) : [next.join(" ")];
  });
}

test("every MCP tool has a CLI command and every CLI command is an MCP tool or deliberately CLI-only", () => {
  registerAllCommands();
  registerAllTools();
  const commands = leaves(program);
  assert.equal(new Set(registeredTools).size, registeredTools.length, "tool names are unique");
  assert.equal(new Set(commands).size, commands.length, "command paths are unique");
  assert.deepEqual(
    [...registeredTools].filter((t) => !MCP_ONLY.includes(t)).sort(),
    Object.keys(PARITY).sort(),
    "add new MCP tools to PARITY together with their CLI command",
  );
  const mapped = Object.values(PARITY).flat();
  assert.deepEqual(
    mapped.filter((command) => !commands.includes(command)),
    [],
    "PARITY names CLI commands that do not exist",
  );
  assert.deepEqual([...commands].sort(), [...mapped, ...CLI_ONLY].sort(), "add new CLI commands to PARITY or CLI_ONLY");
});
