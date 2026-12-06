#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { server } from "./mcp-server.js";
import { registerCloudTools } from "./mcp-tools-cloud.js";
import { registerContainerTools } from "./mcp-tools-containers.js";
import { registerGraphTools } from "./mcp-tools-graph.js";
import { registerLifecycleTools } from "./mcp-tools-lifecycle.js";
import { registerTargetTools } from "./mcp-tools-targets.js";
import { registerTroubleshootTools } from "./mcp-tools-troubleshoot.js";

registerTroubleshootTools();
registerLifecycleTools();
registerGraphTools();
registerTargetTools();
registerContainerTools();
registerCloudTools();

await server.connect(new StdioServerTransport());
process.stderr.write("bc-whale MCP server ready (stdio)\n");
