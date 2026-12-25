import fs from "node:fs";
import path from "node:path";
import { Command } from "../command";
import { DefaultCommandValues } from "../constants";
import { withCommonOptions, workspaceOption } from "../options";
import { LoggingConfig } from "@decaf-ts/logging";
import { printCommandHelp } from "./help.command";

/**
 * @description Reads module paths from a workspace `.gitmodules` file.
 * @summary Parses the quoted paths from the `.gitmodules` file under `basePath` and returns
 * them in declaration order.
 * @param {string} [basePath=process.cwd()] - Directory containing the `.gitmodules` file.
 * @returns {string[]} The module paths listed in `.gitmodules`.
 * @throws {Error} When the `.gitmodules` file cannot be read.
 * @function readGitModules
 * @example
 * const modules = readGitModules(process.cwd());
 * @memberOf module:utils
 */
export function readGitModules(basePath: string = process.cwd()): string[] {
  const gitmodulesPath = path.join(basePath, ".gitmodules");
  const data = fs.readFileSync(gitmodulesPath, "utf8");
  return data.toString().match(/(?<=").*?(?="])/g) || [];
}

/**
 * @description Recursively collects module paths across nested `.gitmodules` files.
 * @summary Walks `.gitmodules` entries from `basePath` up to `maxTraversal` nested levels
 * deep, prefixing nested module paths with their parent path and skipping duplicate or
 * already-visited directories. Unreadable `.gitmodules` files are ignored.
 * @param {string} [basePath=process.cwd()] - Root directory containing the first `.gitmodules`.
 * @param {number} [maxTraversal=2] - Maximum number of nested `.gitmodules` levels to traverse.
 * @returns {string[]} Unique module paths discovered in the tree.
 * @function readGitModulesDeep
 * @example
 * const modules = readGitModulesDeep(process.cwd(), 2);
 * @memberOf module:utils
 */
export function readGitModulesDeep(
  basePath: string = process.cwd(),
  maxTraversal = 2
): string[] {
  const modules = new Set<string>();
  const visited = new Set<string>();

  const walk = (
    currentBasePath: string,
    depth: number,
    relativePrefix = ""
  ) => {
    const normalizedBase = path.resolve(currentBasePath);
    if (visited.has(normalizedBase)) return;
    visited.add(normalizedBase);

    let entries: string[] = [];
    try {
      entries = readGitModules(currentBasePath);
    } catch {
      return;
    }

    for (const entry of entries) {
      const modulePath = relativePrefix
        ? path.join(relativePrefix, entry)
        : entry;
      modules.add(modulePath);
      if (depth <= 0) continue;

      const nestedBase = path.join(currentBasePath, entry);
      const nestedGitmodules = path.join(nestedBase, ".gitmodules");
      if (fs.existsSync(nestedGitmodules)) {
        walk(nestedBase, depth - 1, modulePath);
      }
    }
  };

  walk(basePath, maxTraversal);
  return Array.from(modules);
}

const options = {
  basePath: {
    type: "string",
    default: process.cwd(),
  },
};

/**
 * @class ModulesCommand
 * @extends {Command}
 * @description Lists the decaf-ts submodules discovered from `.gitmodules`.
 * @summary Reads the workspace `.gitmodules` file from the base path and reports each
 * discovered module.
 * @example
 * import { ModulesCommand } from "@decaf-ts/utils";
 * await new ModulesCommand().executeWith({ basePath: process.cwd() });
 * @memberOf module:utils
 */
export class ModulesCommand extends Command<typeof options, void> {
  /**
   * @static
   * @description Declarative CLI metadata for the `modules` command.
   * @summary Defines the command flags, help text, and shared options.
   * @type {CommandDefinition}
   */
  static override definition = withCommonOptions(
    {
      name: "modules",
      description: "list decaf-ts submodules discovered from .gitmodules",
      options: [
        workspaceOption(
          "Directory to read .gitmodules from (defaults to the current working directory)"
        ),
      ],
      helpAfter:
        "\nUse this to discover the module tree before running `run-all`, `npm-link`, or `npm-token`.",
    },
    "Show modules command version"
  );

  constructor() {
    super("ModulesCommand", options);
  }

  protected override help(): void {
    printCommandHelp(
      this.log,
      "modules",
      "List modules discovered from .gitmodules.",
      "modules [options]",
      [
        {
          flag: "--base-path <path>",
          description: "Directory to read .gitmodules from",
          defaultValue: "current working directory",
        },
        {
          flag: "-h, --help",
          description: "Show this help text and exit",
        },
      ],
      ["Each discovered module path is printed on its own line."],
      ["modules", "modules --base-path ../repo"],
    );
  }

  protected async run(
    answers: LoggingConfig & typeof DefaultCommandValues & { basePath: string }
  ): Promise<void> {
    const modules = readGitModules(answers.basePath as string | undefined);
    modules.forEach((module) => this.log.info(module));
  }
}
