import fs from "fs";
import path from "path";
import * as ts from "typescript";
import { Diagnostic } from "typescript";
import { Logger, LogLevel } from "@decaf-ts/logging";

/**
 * @description Formats TypeScript diagnostics as human-readable lines.
 * @summary Renders each diagnostic as `file (line,character): message`, flattening nested
 * diagnostic chains, and joins multiple diagnostics with newlines.
 * @param {Diagnostic[]} diagnostics - TypeScript diagnostics to format.
 * @returns {string} The formatted diagnostic text.
 * @function formatDiagnostics
 * @example
 * const text = formatDiagnostics(ts.getPreEmitDiagnostics(program));
 * @memberOf module:utils
 */
export function formatDiagnostics(diagnostics: Diagnostic[]): string {
  return diagnostics
    .map((diagnostic) => {
      let message = "";
      if (diagnostic.file && diagnostic.start) {
        const { line, character } =
          diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
        message += `${diagnostic.file.fileName} (${line + 1},${character + 1})`;
      }
      message +=
        ": " + ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      return message;
    })
    .join("\n");
}

/**
 * @description Logs formatted TypeScript diagnostics at the requested level.
 * @summary Formats and emits the diagnostics through the logger method matching `logLevel`.
 * @param {Logger} log - Logger used to emit the diagnostics.
 * @param {Diagnostic[]} diagnostics - TypeScript diagnostics to report.
 * @param {LogLevel} logLevel - Logger level/method used for reporting.
 * @returns {string} The formatted diagnostic text that was logged.
 * @throws {Error} Rethrows when the logger cannot emit at the requested level.
 * @function reportDiagnostics
 * @example
 * reportDiagnostics(log, diagnostics, LogLevel.error);
 * @memberOf module:utils
 */
export function reportDiagnostics(
  log: Logger,
  diagnostics: Diagnostic[],
  logLevel: LogLevel
): string {
  const msg = formatDiagnostics(diagnostics);
  try {
    log[logLevel](msg);
  } catch (e: unknown) {
    console.warn(`Failed to get logger for ${logLevel}`);
    throw e;
  }
  return msg;
}

/**
 * @description Reads and parses a TypeScript configuration file.
 * @summary Loads the file text, parses it as JSONC via TypeScript, and resolves the parsed
 * config into file names and compiler options, reporting any parse or config errors.
 * @param {Logger} log - Logger used to report configuration errors.
 * @param {string} configFileName - Path to the `tsconfig.json` file to read.
 * @returns {ts.ParsedCommandLine} The parsed configuration, file names, and compiler options.
 * @function readConfigFile
 * @example
 * const tsConfig = readConfigFile(log, "./tsconfig.json");
 * @memberOf module:utils
 */
export function readConfigFile(log: Logger, configFileName: string) {
  // Read config file
  const configFileText = fs.readFileSync(configFileName).toString();

  // Parse JSON, after removing comments. Just fancier JSON.parse
  const result = ts.parseConfigFileTextToJson(configFileName, configFileText);
  const configObject = result.config;
  if (!configObject) {
    reportDiagnostics(log, [result.error!], LogLevel.error);
  }

  // Extract config infromation
  const configParseResult = ts.parseJsonConfigFileContent(
    configObject,
    ts.sys,
    path.dirname(configFileName)
  );
  if (configParseResult.errors.length > 0)
    reportDiagnostics(log, configParseResult.errors, LogLevel.error);

  return configParseResult;
}

/**
 * @description Logs TypeScript diagnostics and aborts on errors.
 * @summary Warns and suggests messages are logged but tolerated; when any error-category
 * diagnostic is present it reports all diagnostics and throws. Message-category entries are
 * logged at info level.
 * @param {Logger} log - Logger used to report diagnostics.
 * @param {Diagnostic[]} diagnostics - TypeScript diagnostics to evaluate.
 * @returns {void}
 * @throws {Error} When at least one error-category diagnostic is present.
 * @function evalDiagnostics
 * @example
 * evalDiagnostics(log, ts.getPreEmitDiagnostics(program));
 * @memberOf module:utils
 */
export function evalDiagnostics(log: Logger, diagnostics: Diagnostic[]) {
  if (diagnostics && diagnostics.length > 0) {
    const errors = diagnostics.filter(
      (d) => d.category === ts.DiagnosticCategory.Error
    );
    const warnings = diagnostics.filter(
      (d) => d.category === ts.DiagnosticCategory.Warning
    );
    const suggestions = diagnostics.filter(
      (d) => d.category === ts.DiagnosticCategory.Suggestion
    );
    const messages = diagnostics.filter(
      (d) => d.category === ts.DiagnosticCategory.Message
    );
    // Log diagnostics to console

    if (warnings.length) reportDiagnostics(log, warnings, LogLevel.warn);
    if (errors.length) {
      reportDiagnostics(log, diagnostics as Diagnostic[], LogLevel.error);
      throw new Error(
        `TypeScript reported ${diagnostics.length} diagnostic(s) during check; aborting.`
      );
    }
    if (suggestions.length)
      reportDiagnostics(log, suggestions, LogLevel.info);
    if (messages.length) reportDiagnostics(log, messages, LogLevel.info);
  }
}

/**
 * @description Runs pre-emit diagnostics on a TypeScript program.
 * @summary Collects `ts.getPreEmitDiagnostics` for the program and evaluates them through
 * {@link evalDiagnostics}, aborting when errors are reported.
 * @param {Logger} log - Logger used to report diagnostics.
 * @param {ts.Program} program - The TypeScript program to check.
 * @returns {void}
 * @throws {Error} When the program reports error-category diagnostics.
 * @function preCheckDiagnostics
 * @example
 * preCheckDiagnostics(log, ts.createProgram(fileNames, options));
 * @memberOf module:utils
 */
export function preCheckDiagnostics(log: Logger, program: ts.Program) {
  const diagnostics = ts.getPreEmitDiagnostics(program);
  evalDiagnostics(log, diagnostics as any);
}
