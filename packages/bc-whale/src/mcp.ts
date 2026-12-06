#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { server } from "./mcp-server.js";
import { registerAllTools } from "./mcp-tools.js";

registerAllTools();
await server.connect(new StdioServerTransport());
process.stderr.write("bc-whale MCP server ready (stdio)\n");
