import fs from "fs";
import { execSync } from "child_process";
import { LoggingConfig } from "@decaf-ts/logging";
import { Command } from "../command";
import { CommandOptions } from "../types";
import { DefaultCommandOptions, DefaultCommandValues } from "../constants";
import { withCommonOptions } from "../options";
import { copyFile, deletePath, getPackage } from "../../utils";
import {
  BuildMode,
  COMMIT_STRING,
  FULL_VERSION_STRING,
  Modes,
  options,
  PACKAGE_STRING,
  VERSION_STRING,
} from "./build-scripts/helpers";
import { patchFiles as patchBuildFiles } from "./build-scripts/patch";
import {
  build as buildCompile,
  buildTypes,
  checkNodeNextCompatibility,
} from "./build-scripts/compile";
import { bundleProject } from "./build-scripts/bundle";
import { buildProjectDocs } from "./build-scripts/docs";

export {
  getPackageDependencies,
  packageToGlobal,
  parseList,
} from "./build-scripts/helpers";

/**
 * @class BuildScripts
 * @extends {Command}
 * @description Command facade for the Decaf build pipeline.
 * @summary Orchestrates compiling TypeScript to ESM/CJS, generating dual declaration files,
 * bundling with Rollup, generating docs, copying assets, and patching version metadata.
 * The pipeline steps themselves live in the `build-scripts/` modules this facade delegates
 * to; {@link parseList}, {@link packageToGlobal}, and {@link getPackageDependencies} remain
 * re-exported for backward compatibility.
 * @example
 * import { BuildScripts } from "@decaf-ts/utils";
 * const build = new BuildScripts();
 * await build.executeWith({ dev: true, buildMode: "build" });
 * @memberOf module:utils
 */
export class BuildScripts extends Command<
  CommandOptions<typeof options>,
  void
> {
  /**
   * @static
   * @description Declarative CLI metadata for the `build-scripts` command.
   * @summary Defines the build flags, help text, and shared options used when the `decaf`
   * CLI renders and forwards this command.
   * @type {CommandDefinition}
   */
  static override definition = withCommonOptions(
    {
      name: "build",
      description: "Run decaf build scripts",
      options: [
        {
          name: "dev",
          flag: "--dev",
          description: "Run the development build pipeline",
          type: "boolean",
        },
        {
          name: "prod",
          flag: "--prod",
          description: "Run the production build pipeline",
          type: "boolean",
        },
        {
          name: "buildMode",
          flag: "--build-mode <mode>",
          description: "Select build mode (build|bundle|all)",
          type: "string",
          defaultValue: "all",
        },
        {
          name: "includes",
          flag: "--includes <list>",
          description: "Comma separated bundle includes list",
          type: "string",
        },
        {
          name: "externals",
          flag: "--externals <list>",
          description: "Comma separated externals list",
          type: "string",
        },
        {
          name: "docs",
          flag: "--docs",
          description: "Generate documentation",
          type: "boolean",
        },
        {
          name: "commands",
          flag: "--commands",
          description: "Include CLI commands bundle",
          type: "boolean",
        },
        {
          name: "entry",
          flag: "--entry <path>",
          description: "Override entry file path",
          type: "string",
        },
      ],
      helpAfter:
        "\nBuild mode defaults to `all`. Use `--dev` or `--prod` to select a pipeline, `--docs` to generate docs, and `--commands` to include the CLI command bundle.",
    },
    "Show build-scripts version"
  );

  private replacements: Record<string, string> = {};
  private readonly pkgVersion: string;
  private readonly pkgName: string;
  private readonly commitHash: string;
  private readonly fullVersion: string;

  private get compileContext() {
    return {
      log: this.log,
      pkgName: this.pkgName,
      pkgVersion: this.pkgVersion,
    };
  }

  constructor() {
    super(
      "BuildScripts",
      Object.assign({}, DefaultCommandOptions, options) as CommandOptions<
        typeof options
      >
    );
    const pkg = getPackage() as { name: string; version: string };
    const { name, version } = pkg;
    this.pkgName = name.includes("@") ? name.split("/")[1] : name;
    this.pkgVersion = version;
    try {
      this.commitHash = execSync("git rev-parse --short HEAD", {
        encoding: "utf8",
      }).trim();
    } catch {
      this.commitHash = "unknown";
    }
    this.fullVersion = `${this.pkgVersion}-${this.commitHash}`;
    this.replacements[VERSION_STRING] = this.pkgVersion;
    this.replacements[COMMIT_STRING] = this.commitHash;
    this.replacements[FULL_VERSION_STRING] = this.fullVersion;
    this.replacements[PACKAGE_STRING] = name;
  }

  /**
   * @description Patches files with version, commit, full version, and package name.
   * @summary This method reads all files in a directory, finds placeholders for version,
   * commit hash, full version, and package name, and replaces them with the actual values
   * from package.json and the current git revision.
   * @param {string} p - The path to the directory containing the files to patch.
   */
  patchFiles(p: string) {
    patchBuildFiles(p, {
      log: this.log,
      replacements: this.replacements,
      commitHash: this.commitHash,
      fullVersion: this.fullVersion,
    });
  }

  /**
   * @description Copies assets to the build output directory.
   * @summary This method checks for the existence of an 'assets' directory in the source
   * and copies it to the appropriate build output directory (lib or dist).
   * @param {Modes} mode - The build mode (CJS or ESM).
   */
  copyAssets(mode: Modes) {
    const log = this.log.for(this.copyAssets);
    let hasAssets = false;
    try {
      hasAssets = fs.statSync("./src/assets").isDirectory();
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e: unknown) {
      return log.verbose(`No assets found in ./src/assets to copy`);
    }
    if (hasAssets)
      copyFile(
        "./src/assets",
        `./${mode === Modes.CJS ? "lib" : "dist"}/assets`
      );
  }

  /**
   * @description Bundles the project using Rollup.
   * @summary This method configures and runs Rollup to bundle the project. It handles
   * different module formats, development and production builds, and external dependencies.
   * @param {Modes} mode - The module format (CJS or ESM).
   * @param {boolean} isDev - Whether it's a development build.
   * @param {boolean} isLib - Whether it's a library build.
   * @param {string} [entryFile="src/index.ts"] - The entry file for the bundle.
   * @param {string} [nameOverride=this.pkgName] - The name of the output bundle.
   * @param {string|string[]} [externalsArg] - A list of external dependencies.
   * @param {string|string[]} [includeArg] - A list of dependencies to include.
   * @returns {Promise<void>}
   */
  async bundle(
    mode: Modes,
    isDev: boolean,
    isLib: boolean,
    entryFile: string = "./src/index.ts",
    nameOverride: string = this.pkgName,
    externalsArg?: string | string[],
    includeArg: string | string[] = [
      "prompts",
      "styled-string-builder",
      "typed-object-accumulator",
      "@decaf-ts/logging",
    ]
  ) {
    return bundleProject(
      this.compileContext,
      mode,
      isDev,
      isLib,
      entryFile,
      nameOverride,
      externalsArg,
      includeArg
    );
  }

  private async buildByEnv(
    entryFile: string = "./src/index.ts",
    isDev: boolean,
    mode: BuildMode = BuildMode.ALL,
    validateNodeNext = false,
    includesArg?: string | string[],
    externalsArg?: string | string[],
    includeTests = false
  ) {
    const ctx = this.compileContext;
    if (validateNodeNext) await checkNodeNextCompatibility(ctx, includeTests);
    // note: includes and externals will be passed through from run() into this method by callers
    try {
      deletePath("lib");
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e: unknown) {
      // do nothing
    }
    try {
      deletePath("dist");
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e: unknown) {
      // do nothing
    }

    if ([BuildMode.ALL, BuildMode.BUILD].includes(mode)) {
      fs.mkdirSync("lib", { recursive: true });
      await buildCompile(ctx, isDev, Modes.ESM, false, includeTests);
      await buildCompile(ctx, isDev, Modes.CJS, false, includeTests);
      await buildTypes(ctx, isDev, includeTests);
      this.patchFiles("lib");
    }

    if ([BuildMode.ALL, BuildMode.BUNDLE].includes(mode)) {
      fs.mkdirSync("dist", { recursive: true });
      await this.bundle(
        Modes.ESM,
        isDev,
        false,
        entryFile || "./src/index.ts",
        this.pkgName,
        externalsArg,
        includesArg
      );
      await this.bundle(
        Modes.CJS,
        isDev,
        false,
        entryFile || "./src/index.ts",
        this.pkgName,
        externalsArg,
        includesArg
      );
      this.patchFiles("dist");
    }

    this.copyAssets(Modes.CJS);
    this.copyAssets(Modes.ESM);
  }

  /**
   * @description Builds the project for development.
   * @summary This method runs the build process with development-specific configurations.
   * @param {BuildMode} [mode=BuildMode.ALL] - The build mode (build, bundle, or all).
   * @param {string|string[]} [includesArg] - A list of dependencies to include.
   * @param {string|string[]} [externalsArg] - A list of external dependencies.
   * @returns {Promise<void>}
   */
  async buildDev(
    entryFile: string = "./src/index.ts",
    mode: BuildMode = BuildMode.ALL,
    validateNodeNext = false,
    includesArg?: string | string[],
    externalsArg?: string | string[],
    includeTests = false
  ) {
    return this.buildByEnv(
      entryFile,
      true,
      mode,
      validateNodeNext,
      includesArg,
      externalsArg,
      includeTests
    );
  }

  /**
   * @description Builds the project for production.
   * @summary This method runs the build process with production-specific configurations,
   * including minification and other optimizations.
   * @param {BuildMode} [mode=BuildMode.ALL] - The build mode (build, bundle, or all).
   * @param {string|string[]} [includesArg] - A list of dependencies to include.
   * @param {string|string[]} [externalsArg] - A list of external dependencies.
   * @returns {Promise<void>}
   */
  async buildProd(
    entryFile: string = "./src/index.ts",
    mode: BuildMode = BuildMode.ALL,
    validateNodeNext = false,
    includesArg?: string | string[],
    externalsArg?: string | string[],
    includeTests = false
  ) {
    return this.buildByEnv(
      entryFile,
      false,
      mode,
      validateNodeNext,
      includesArg,
      externalsArg,
      includeTests
    );
  }

  /**
   * @description Generates the project documentation.
   * @summary This method uses JSDoc and other tools to generate HTML documentation for the project.
   * It also patches the README.md file with version and package size information.
   * @returns {Promise<void>}
   */
  async buildDocs() {
    return buildProjectDocs({
      log: this.log,
      replacements: this.replacements,
    });
  }

  protected async run<R>(
    answers: LoggingConfig &
      typeof DefaultCommandValues & { [k in keyof typeof options]: unknown }
  ): Promise<string | void | R> {
    const {
      dev,
      prod,
      docs,
      buildMode,
      includes,
      externals,
      entry,
      validateNodeNext,
      includeTests,
    } = answers as any;
    if (dev) {
      return await this.buildDev(
        entry || "./src/index.ts",
        buildMode as BuildMode,
        !!validateNodeNext,
        includes,
        externals,
        !!includeTests
      );
    }
    if (prod) {
      return await this.buildProd(
        entry || "./src/index.ts",
        buildMode as BuildMode,
        !!validateNodeNext,
        includes,
        externals,
        !!includeTests
      );
    }
    if (docs) {
      return await this.buildDocs();
    }
  }
}
