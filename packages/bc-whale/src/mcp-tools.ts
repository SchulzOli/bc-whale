import { registerJobTool } from "./mcp-server.js";
import { registerCloudTools } from "./mcp-tools-cloud.js";
import { registerContainerTools } from "./mcp-tools-containers.js";
import { registerGraphTools } from "./mcp-tools-graph.js";
import { registerLifecycleTools } from "./mcp-tools-lifecycle.js";
import { registerTargetTools } from "./mcp-tools-targets.js";
import { registerTroubleshootTools } from "./mcp-tools-troubleshoot.js";

/** Registers every tool on the shared server; kept apart from connecting so tests can inspect the tool list. */
export function registerAllTools() {
  registerTroubleshootTools();
  registerLifecycleTools();
  registerGraphTools();
  registerTargetTools();
  registerContainerTools();
  registerCloudTools();
  registerJobTool();
}
