import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { LoggingConfig } from "@decaf-ts/logging";
import { Command } from "../command";
import { DefaultCommandValues } from "../constants";
import { withCommonOptions, workspaceOption } from "../options";
import { readGitModules } from "./modules.command";
import { printCommandHelp } from "./help.command";

const options = {
  basePath: {
    type: "string",
    default: process.cwd(),
  },
  command: {
    type: "string",
    default: undefined,
  },
};

/**
 * @class RunAllCommand
 * @extends {Command}
 * @description Runs a shell command across every module listed in `.gitmodules`.
 * @summary Discovers modules from the base path's `.gitmodules` and executes the supplied
 * command in each module, stopping on the first failure.
 * @example
 * import { RunAllCommand } from "@decaf-ts/utils";
 * await new RunAllCommand().executeWith({ command: "npm test" });
 * @memberOf module:utils
 */
export class RunAllCommand extends Command<typeof options, void> {
  /**
   * @static
   * @description Declarative CLI metadata for the `run-all` command.
   * @summary Defines the command flags, help text, and shared options.
   * @type {CommandDefinition}
   */
  static override definition = withCommonOptions(
    {
      name: "run-all",
      description: "run a shell command across every module listed in .gitmodules",
      options: [
        workspaceOption(
          "Directory to read .gitmodules from (defaults to the current working directory)"
        ),
        {
          name: "command",
          flag: "--command <cmd>",
          description: "Shell command to execute in each module",
          type: "string",
        },
      ],
      helpAfter: "\nThe command stops on the first failing module command.",
    },
    "Show run-all command version"
  );

  constructor() {
    super("RunAllCommand", options);
  }

  protected override help(): void {
    printCommandHelp(
      this.log,
      "run-all",
      "Run a shell command in every module listed in .gitmodules.",
      "run-all [options] --command <cmd>",
      [
        {
          flag: "--base-path <path>",
          description: "Directory to read .gitmodules from",
          defaultValue: "current working directory",
        },
        {
          flag: "--command <cmd>",
          description: "Shell command to execute in each module",
        },
        {
          flag: "-h, --help",
          description: "Show this help text and exit",
        },
      ],
      [
        "The command fails fast if any module invocation fails.",
      ],
      [
        "run-all --command npm test",
        "run-all --base-path ../repo --command npm run lint",
      ]
    );
  }

  protected async run(
    answers: LoggingConfig &
      typeof DefaultCommandValues & {
        basePath: unknown;
        command: unknown;
      }
  ): Promise<void> {
    const basePath =
      typeof answers.basePath === "string" && answers.basePath.trim().length > 0
        ? answers.basePath.trim()
        : process.cwd();
    const command =
      typeof answers.command === "string" ? answers.command.trim() : "";

    if (command.length === 0) {
      throw new Error("run-all requires a command to execute");
    }

    const modules = readGitModules(basePath);
    for (const moduleName of modules) {
      const moduleRoot = path.join(basePath, moduleName);
      if (!fs.existsSync(moduleRoot)) continue;

      console.log(`running ${command} ${moduleName}`);
      try {
        execSync(command, {
          cwd: moduleRoot,
          env: process.env,
          stdio: "inherit",
        });
      } catch {
        process.exit(1);
      }
    }
  }
}
