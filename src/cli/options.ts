/**
 * @description Supported value types for a declarative CLI option.
 * @summary Enumerates the value shapes understood by the shared option and command
 * definition infrastructure: boolean flags, single string values, and repeatable string lists.
 * @typedef {"boolean" | "string" | "string[]"} CommandOptionType
 * @memberOf module:utils
 */
export type CommandOptionType = "boolean" | "string" | "string[]";

/**
 * @description Declarative description of a single CLI option.
 * @summary Describes how an option is named, surfaced in help output, parsed, and
 * forwarded to command handlers. Shared by the `utils` command metadata and the
 * `decaf` CLI bridge so both expose identical flags.
 * @typedef {Object} CommandOptionDefinition
 * @property {string} name - Property name used in parsed option values.
 * @property {string} flag - Commander-style flag specification (for example `--base-path <path>`).
 * @property {string} description - Human-readable help text for the option.
 * @property {CommandOptionType} type - Value shape of the option.
 * @property {string | boolean | string[]} [defaultValue] - Value used when the option is omitted.
 * @property {string} [answerKey] - Target value key when it differs from `name`.
 * @property {boolean} [allowFalse] - Whether an explicit `false` value is preserved for a boolean option.
 * @property {boolean} [optionalValue] - Whether the option accepts an optional value (for example `[boolean]`).
 * @memberOf module:utils
 */
export type CommandOptionDefinition = {
  name: string;
  flag: string;
  description: string;
  type: CommandOptionType;
  defaultValue?: string | boolean | string[];
  answerKey?: string;
  allowFalse?: boolean;
  optionalValue?: boolean;
};

/**
 * @description Declarative definition of a CLI command.
 * @summary Pairs the command name and description with its option list and optional
 * aliases and help epilogue, providing a single source of truth that can be rendered
 * into a Commander command or forwarded from the `decaf` CLI bridge.
 * @typedef {Object} CommandDefinition
 * @property {string} name - Command name as invoked on the CLI.
 * @property {string} description - Human-readable description shown in help output.
 * @property {CommandOptionDefinition[]} options - Options accepted by the command.
 * @property {string[]} [aliases] - Alternative names accepted for the command.
 * @property {string} [helpAfter] - Extra help text appended after the option list.
 * @memberOf module:utils
 */
export type CommandDefinition = {
  name: string;
  description: string;
  options: CommandOptionDefinition[];
  aliases?: string[];
  helpAfter?: string;
};

/**
 * @description Declares a CLI option definition.
 * @summary Typed identity helper for constructing a {@link CommandOptionDefinition};
 * the supplied definition is returned unchanged.
 * @param {CommandOptionDefinition} definition - The option definition to declare.
 * @returns {CommandOptionDefinition} The same option definition instance.
 * @function defineOption
 * @example
 * const basePath = defineOption({
 *   name: "basePath",
 *   flag: "--base-path <path>",
 *   description: "Directory to read .gitmodules from",
 *   type: "string",
 * });
 * @memberOf module:utils
 */
export function defineOption(
  definition: CommandOptionDefinition
): CommandOptionDefinition {
  return definition;
}

/**
 * @description Declares a CLI command definition.
 * @summary Typed identity helper for constructing a {@link CommandDefinition};
 * the supplied definition is returned unchanged.
 * @param {CommandDefinition} definition - The command definition to declare.
 * @returns {CommandDefinition} The same command definition instance.
 * @function defineCommand
 * @example
 * const definition = defineCommand({
 *   name: "modules",
 *   description: "list decaf-ts submodules",
 *   options: [],
 * });
 * @memberOf module:utils
 */
export function defineCommand(definition: CommandDefinition): CommandDefinition {
  return definition;
}

/**
 * @description Creates the standard `--version` option definition.
 * @summary Returns a boolean option named `version` that, when set, makes a command
 * report its version instead of running its main action.
 * @param {string} [description="Show command version"] - Help text for the version option.
 * @returns {CommandOptionDefinition} The version option definition.
 * @function versionOption
 * @example
 * const definition = defineCommand({
 *   name: "my-command",
 *   description: "Example command",
 *   options: [versionOption()],
 * });
 * @memberOf module:utils
 */
export function versionOption(
  description = "Show command version"
): CommandOptionDefinition {
  return defineOption({
    name: "version",
    flag: "--version",
    description,
    type: "boolean",
  });
}

/**
 * @description Creates the shared logging option definitions.
 * @summary Returns the `--verbose`, `--logLevel`, `--logStyle`, `--timestamp`, and
 * `--banner` option definitions used across `utils` commands so logging behavior is
 * configured consistently.
 * @returns {CommandOptionDefinition[]} The shared logging option definitions.
 * @function loggingOptions
 * @example
 * const definition = defineCommand({
 *   name: "my-command",
 *   description: "Example command",
 *   options: loggingOptions(),
 * });
 * @memberOf module:utils
 */
export function loggingOptions(): CommandOptionDefinition[] {
  return [
    defineOption({
      name: "verbose",
      flag: "-V, --verbose",
      description: "Enable verbose logging",
      type: "boolean",
    }),
    defineOption({
      name: "logLevel",
      flag: "--logLevel <level>",
      description:
        "Override the CLI log level (error, warn, info, verbose, debug, trace, silly)",
      type: "string",
      defaultValue: "info",
    }),
    defineOption({
      name: "logStyle",
      flag: "--logStyle [boolean]",
      description: "Enable or disable log styling",
      type: "boolean",
      allowFalse: true,
      optionalValue: true,
    }),
    defineOption({
      name: "timestamp",
      flag: "--timestamp [boolean]",
      description: "Show or hide log timestamps",
      type: "boolean",
      allowFalse: true,
      optionalValue: true,
    }),
    defineOption({
      name: "banner",
      flag: "--banner [boolean]",
      description: "Show or hide the CLI banner",
      type: "boolean",
      allowFalse: true,
      optionalValue: true,
    }),
  ];
}

/**
 * @description Creates the shared command option definitions.
 * @summary Returns the {@link versionOption} definition followed by
 * {@link loggingOptions}, forming the base option set prepended by
 * {@link withCommonOptions}.
 * @param {string} [versionDescription] - Help text for the `--version` option.
 * @returns {CommandOptionDefinition[]} The version and logging option definitions.
 * @function commonCommandOptions
 * @example
 * const options = commonCommandOptions("Show my-command version");
 * console.log(options.map((option) => option.flag));
 * @memberOf module:utils
 */
export function commonCommandOptions(
  versionDescription?: string
): CommandOptionDefinition[] {
  return [versionOption(versionDescription), ...loggingOptions()];
}

/**
 * @description Creates the shared workspace selection option definition.
 * @summary Returns the `--base-path <path>` string option used by commands that
 * discover or traverse the workspace `.gitmodules` tree.
 * @param {string} [description="Directory to read .gitmodules from (defaults to the current working directory)"] - Help text for the base-path option.
 * @param {string} [defaultValue] - Optional default directory when the option is omitted.
 * @returns {CommandOptionDefinition} The workspace option definition.
 * @function workspaceOption
 * @example
 * const basePath = workspaceOption("Workspace root", process.cwd());
 * @memberOf module:utils
 */
export function workspaceOption(
  description = "Directory to read .gitmodules from (defaults to the current working directory)",
  defaultValue?: string
): CommandOptionDefinition {
  return defineOption({
    name: "basePath",
    flag: "--base-path <path>",
    description,
    type: "string",
    ...(defaultValue !== undefined ? { defaultValue } : {}),
  });
}

/**
 * @description Prepends the shared command options to a command definition.
 * @summary Returns a new command definition whose option list begins with
 * {@link commonCommandOptions} followed by the definition's own options.
 * @param {CommandDefinition} definition - The command definition to extend.
 * @param {string} [versionDescription] - Help text for the prepended `--version` option.
 * @returns {CommandDefinition} A new command definition including the shared options.
 * @function withCommonOptions
 * @example
 * export const definition = withCommonOptions({
 *   name: "modules",
 *   description: "list decaf-ts submodules",
 *   options: [workspaceOption()],
 * });
 * @memberOf module:utils
 */
export function withCommonOptions(
  definition: Omit<CommandDefinition, "options"> & {
    options: CommandOptionDefinition[];
  },
  versionDescription?: string
): CommandDefinition {
  return defineCommand({
    ...definition,
    options: [
      ...commonCommandOptions(versionDescription),
      ...definition.options,
    ],
  });
}
