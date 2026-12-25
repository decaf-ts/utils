import { ParseArgsResult } from "../input/types";
import { CommandOptions } from "./types";
import { CommandDefinition } from "./options";
import { UserInput } from "../input/input";
import { DefaultCommandOptions, DefaultCommandValues } from "./constants";
import { getDependencies, getPackageVersion } from "../utils/fs";
import { printBanner } from "../output/common";
import {
  LoggedClass,
  LoggedEnvironment,
  Logger,
  Logging,
  LoggingConfig,
} from "@decaf-ts/logging";

/**
 * @class Command
 * @abstract
 * @template I - The type of input options for the command.
 * @template R - The return type of the command execution.
 * @memberOf module:utils
 * @description Abstract base class for command implementation.
 * @summary Provides a structure for creating command-line interface commands with input handling, logging, and execution flow.
 *
 * @param {string} name - The name of the command.
 * @param {CommandOptions<I>} [inputs] - The input options for the command.
 * @param {string[]} [requirements] - The list of required dependencies for the command.
 */
export abstract class Command<I, R> extends LoggedClass {
  /**
   * @static
   * @description Static logger for the Command class.
   * @type {Logger}
   */
  static log: Logger;
  /**
   * @static
   * @description Declarative CLI metadata for the command.
   * @summary Optional {@link CommandDefinition} describing the command name, description,
   * options, aliases, and help epilogue so the `decaf` CLI can render and forward the
   * command from a single source of truth.
   * @type {CommandDefinition}
   */
  static definition?: CommandDefinition;

  protected constructor(
    protected name: string,
    protected inputs: CommandOptions<I> = {} as unknown as CommandOptions<I>,
    protected requirements: string[] = []
  ) {
    super();
    if (!Command.log) {
      Object.defineProperty(Command, "log", {
        writable: false,
        value: Logging.for(Command.name),
      });
    }
    this.inputs = Object.assign(
      {},
      DefaultCommandOptions,
      inputs
    ) as CommandOptions<I>;
  }

  /**
   * @protected
   * @async
   * @description Checks if all required dependencies are present.
   * @summary Retrieves the list of dependencies and compares it against the required dependencies for the command.
   * @returns {Promise<void>} A promise that resolves when the check is complete.
   *
   * @mermaid
   * sequenceDiagram
   *   participant Command
   *   participant getDependencies
   *   participant Set
   *   Command->>getDependencies: Call
   *   getDependencies-->>Command: Return {prod, dev, peer}
   *   Command->>Set: Create Set from prod, dev, peer
   *   Set-->>Command: Return unique dependencies
   *   Command->>Command: Compare against requirements
   *   alt Missing dependencies
   *     Command->>Command: Add to missing list
   *   end
   *   Note over Command: If missing.length > 0, handle missing dependencies
   */
  protected async checkRequirements(): Promise<void> {
    const { prod, dev, peer } = await getDependencies();
    const missing = [];
    const fullList = Array.from(
      new Set([...prod, ...dev, ...peer]).values()
    ).map((d) => d.name);
    for (const dep of this.requirements)
      if (!fullList.includes(dep)) missing.push(dep);

    if (!missing.length) return;
  }

  /**
   * @protected
   * @description Provides help information for the command.
   * @summary This method should be overridden in derived classes to provide specific help information.
   * @param {ParseArgsResult} args - The parsed command-line arguments.
   * @returns {void}
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected help(args: ParseArgsResult): void {
    return this.log.info(
      `This is help. I'm no use because I should have been overridden.`
    );
  }

  /**
   * @protected
   * @abstract
   * @description Runs the command with the provided arguments.
   * @summary This method should be implemented in derived classes to define the command's behavior.
   * @param {ParseArgsResult} answers - The parsed command-line arguments.
   * @returns {Promise<R | string | void>} A promise that resolves with the command's result.
   */
  protected abstract run<R>(
    answers: LoggingConfig &
      typeof DefaultCommandValues & { [k in keyof I]: unknown }
  ): Promise<R | string | void>;

  /**
   * @description Executes the command from pre-parsed values instead of parsing argv.
   * @summary Merges default command values, per-option defaults, and the supplied values,
   * accumulates them through the logging environment, then handles `--version`, `--help`,
   * and banner output before delegating to {@link run}. This entry point is used by the
   * `decaf` CLI bridge, which parses options with Commander and forwards the resulting
   * values to the underlying `utils` command.
   * @param {Record<string, unknown>} [values={}] - Parsed option values, optionally containing a `positionals` array.
   * @param {Object} [options={}] - Execution overrides.
   * @param {boolean} [options.showBanner] - Set to `false` to suppress banner output even when `banner` is enabled in the environment.
   * @param {string | function(): string} [options.version] - Version string (or provider) returned when `version` is requested; defaults to the package version.
   * @param {function(): (void | Promise<void>)} [options.help] - Help renderer invoked when `help` is requested; defaults to {@link help}.
   * @param {ParseArgsResult} [options.parsedArgs] - Pre-parsed arguments passed to {@link help}; synthesized from `values` when omitted.
   * @returns {Promise<R | string | void>} The command result, the version/help output, or `void`.
   * @throws {Error} Propagates any error thrown by {@link run}.
   * @mermaid
   * %%{init: {'theme': 'base', 'themeVariables': { 'actorBkg': '#e8f1fb', 'actorBorder': '#9db8d6', 'signalColor': '#5b6b8c', 'labelBoxBkgColor': '#f3e8fb', 'labelBoxBorderColor': '#b79ad6', 'noteBkgColor': '#fff6dd', 'noteBorderColor': '#dcc58a', 'activationBkgColor': '#e8f1fb', 'activationBorderColor': '#9db8d6' }}}%%
   * sequenceDiagram
   *   autonumber
   *   participant Caller
   *   participant Command
   *   participant LoggedEnvironment
   *   participant printBanner
   *   Caller->>Command: executeWith(values, options)
   *   activate Command
   *   Command->>LoggedEnvironment: accumulate(resolvedValues)
   *   activate LoggedEnvironment
   *   LoggedEnvironment-->>Command: accumulated environment
   *   deactivate LoggedEnvironment
   *   alt version requested
   *     Command-->>Caller: version string
   *   else help requested
   *     Command->>Command: help output
   *     Command-->>Caller: help
   *   else banner enabled
   *     Command->>printBanner: printBanner(log)
   *     activate printBanner
   *     printBanner-->>Command: written
   *     deactivate printBanner
   *     Command->>Command: await run(env)
   *     Command-->>Caller: result
   *   else banner disabled
   *     Command->>Command: await run(env)
   *     Command-->>Caller: result
   *   end
   *   deactivate Command
   */
  async executeWith(
    values: Record<string, unknown> = {},
    options: {
      showBanner?: boolean;
      version?: string | (() => string);
      help?: () => void | Promise<void>;
      parsedArgs?: ParseArgsResult;
    } = {}
  ): Promise<R | string | void> {
    const { positionals = [], ...rest } = values as {
      positionals?: string[];
    };
    const commandDefaults: Record<string, unknown> = {};
    for (const [key, option] of Object.entries(this.inputs ?? {})) {
      commandDefaults[key] = (
        option as { default?: unknown } | undefined
      )?.default;
    }
    const resolvedValues = Object.assign(
      {},
      DefaultCommandValues,
      commandDefaults,
      rest
    );
    const accumulated: Record<string, unknown> =
      LoggedEnvironment.accumulate(
        resolvedValues
      ) as unknown as Record<string, unknown>;
    const env: Record<string, unknown> = {};
    for (const key of Object.keys(resolvedValues)) {
      const value = resolvedValues[key];
      env[key] =
        value !== null && typeof value === "object"
          ? value
          : accumulated[key];
    }
    env.positionals = positionals;
    const parsedArgs: ParseArgsResult = options.parsedArgs ?? {
      values: rest as ParseArgsResult["values"],
      positionals,
    };
    const { version, help, banner } = env as {
      version?: unknown;
      help?: unknown;
      banner?: unknown;
    };

    if (version) {
      if (options.version !== undefined) {
        return typeof options.version === "function"
          ? options.version()
          : options.version;
      }
      return getPackageVersion();
    }

    if (help) {
      if (options.help) return options.help();
      return this.help(parsedArgs);
    }

    if (options.showBanner !== false && banner)
      printBanner(
        this.log.for(printBanner, {
          timestamp: false,
          style: false,
          context: false,
          logLevel: false,
        })
      );

    let result;
    // eslint-disable-next-line no-useless-catch
    try {
      result = await this.run(env as any);
    } catch (e: unknown) {
      throw e;
    }

    return result as R;
  }

  /**
   * @async
   * @description Executes the command.
   * @summary Parses process arguments with {@link UserInput} and delegates the execution
   * flow (values accumulation, version/help handling, banner output, and {@link run}) to
   * {@link executeWith}.
   * @returns {Promise<R | string | void>} A promise that resolves with the command's result.
   *
   * @mermaid
   * sequenceDiagram
   *   participant Command
   *   participant UserInput
   *   participant Logging
   *   participant getPackageVersion
   *   participant printBanner
   *   Command->>UserInput: parseArgs(inputs)
   *   UserInput-->>Command: Return ParseArgsResult
   *   Command->>Command: Process options
   *   Command->>Logging: setConfig(options)
   *   alt version requested
   *     Command->>getPackageVersion: Call
   *     getPackageVersion-->>Command: Return version
   *   else help requested
   *     Command->>Command: help(args)
   *   else banner requested
   *     Command->>printBanner: Call
   *   end
   *   Command->>Command: run(args)
   *   alt error occurs
   *     Command->>Command: Log error
   *   end
   *   Command-->>Command: Return result
   */
  async execute(): Promise<R | string | void> {
    const args: ParseArgsResult = UserInput.parseArgs(this.inputs);
    return this.executeWith(
      { ...args.values, positionals: args.positionals },
      { showBanner: true, parsedArgs: args }
    );
  }
}
