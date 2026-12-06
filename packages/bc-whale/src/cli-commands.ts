import { registerCloudCommands } from "./cli-commands-cloud.js";
import { registerContainerCommands } from "./cli-commands-containers.js";
import { registerGraphCommands } from "./cli-commands-graph.js";
import { registerIntegrationCommands } from "./cli-commands-integration.js";
import { registerLifecycleCommands } from "./cli-commands-lifecycle.js";
import { registerTargetCommands } from "./cli-commands-targets.js";
import { registerTroubleshootCommands } from "./cli-commands-troubleshoot.js";

/** Registers every command on the shared program; kept apart from parsing so tests can inspect the command tree. */
export function registerAllCommands() {
  registerLifecycleCommands();
  registerGraphCommands();
  registerTroubleshootCommands();
  registerTargetCommands();
  registerContainerCommands();
  registerCloudCommands();
  registerIntegrationCommands();
}
