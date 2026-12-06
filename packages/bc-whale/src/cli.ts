#!/usr/bin/env node
import { registerAllCommands } from "./cli-commands.js";
import { program } from "./cli-program.js";

registerAllCommands();
program.parseAsync(process.argv);
