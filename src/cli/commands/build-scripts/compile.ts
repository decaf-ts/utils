import fs from "fs";
import path from "path";
import * as ts from "typescript";
import {
  Diagnostic,
  EmitResult,
  ModuleKind,
  ModuleResolutionKind,
} from "typescript";
import { Logger } from "@decaf-ts/logging";
import { getAllFiles } from "../../../utils";
import { Modes, TsBuildTarget } from "./helpers";
import { cjs2Transformer, selectTsFileNames, withExtension } from "./transforms";
import {
  evalDiagnostics,
  preCheckDiagnostics,
  readConfigFile,
} from "./diagnostics";

/**
 * @description Context shared by the TypeScript compile and bundle helpers.
 * @summary Carries the logger and package identity used for progress reporting.
 * @typedef {Object} BuildCompileContext
 * @property {Logger} log - Logger used to report build progress.
 * @property {string} pkgName - Unscoped package name being built.
 * @property {string} pkgVersion - Package version being built.
 * @memberOf module:utils
 */
export type BuildCompileContext = {
  log: Logger;
  pkgName: string;
  pkgVersion: string;
};

/**
 * @description Applies a compiler option profile for a build target.
 * @summary Mutates the supplied compiler options according to {@link TsBuildTarget},
 * setting module kind, resolution, output directory, root directory, and declaration
 * emit flags, then configures inline or external source maps based on mode. NodeNext
 * validation disables source map output.
 * @param {ts.CompilerOptions} options - Compiler options to mutate in place.
 * @param {TsBuildTarget} target - The build profile to apply.
 * @param {boolean} isDev - Whether to inline source maps (development) or emit `.map` files.
 * @param {boolean} [includeTests=false] - Whether the root directory should allow test files (`"."`).
 * @returns {void}
 * @function applyTsConfigProfile
 * @example
 * applyTsConfigProfile(tsConfig.options, TsBuildTarget.ESM, true);
 * @memberOf module:utils
 */
export function applyTsConfigProfile(
  options: ts.CompilerOptions,
  target: TsBuildTarget,
  isDev: boolean,
  includeTests = false
) {
  options.declaration = false;
  options.emitDeclarationOnly = false;
  options.noEmit = false;
  options.outFile = undefined;
  options.moduleResolution = ModuleResolutionKind.Bundler;

  switch (target) {
    case TsBuildTarget.ESM:
      options.module = ModuleKind.ESNext;
      options.outDir = "lib/esm";
      options.rootDir = includeTests ? "." : path.resolve("./src");
      break;
    case TsBuildTarget.CJS_CHECK:
      options.module = (ModuleKind as any).Preserve ?? ModuleKind.ESNext;
      options.moduleResolution = ModuleResolutionKind.Bundler;
      options.noEmit = true;
      options.outDir = undefined;
      options.rootDir = includeTests ? "." : path.resolve("./src");
      break;
    case TsBuildTarget.TYPES:
      options.module = ModuleKind.ESNext;
      options.outDir = "lib/types";
      options.declaration = true;
      options.emitDeclarationOnly = true;
      options.rootDir = includeTests ? "." : path.resolve("./src");
      break;
    case TsBuildTarget.NODE_NEXT_VALIDATE:
      options.module = ModuleKind.NodeNext;
      options.moduleResolution = ModuleResolutionKind.NodeNext;
      options.noEmit = true;
      options.rootDir = includeTests ? "." : path.resolve("./src");
      break;
    case TsBuildTarget.BUNDLE:
      options.module = ModuleKind.ESNext;
      options.moduleResolution = ModuleResolutionKind.Bundler;
      options.outDir = "dist";
      options.isolatedModules = false;
      options.outFile = undefined;
      options.rootDir = includeTests ? "." : path.resolve("./src");
      break;
  }

  if (target === TsBuildTarget.NODE_NEXT_VALIDATE) {
    options.inlineSourceMap = false;
    options.inlineSources = false;
    options.sourceMap = false;
    return;
  }

  if (isDev) {
    options.inlineSourceMap = true;
    options.inlineSources = true;
    options.sourceMap = false;
  } else {
    options.inlineSourceMap = false;
    options.inlineSources = false;
    options.sourceMap = true;
  }
}

/**
 * @description Type-checks the project without emitting output.
 * @summary Reads `tsconfig.json`, applies the matching target profile (bundle, ESM, or CJS
 * check), creates a TypeScript program over the selected files, and runs pre-emit
 * diagnostics, aborting on errors.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @param {boolean} isDev - Development mode flag used for source map configuration.
 * @param {Modes} mode - Module mode being checked.
 * @param {boolean} [bundle=false] - Whether to check using the bundle target profile.
 * @param {boolean} [includeTests=false] - Whether to include test files in the program.
 * @returns {Promise<void>} A promise that resolves when diagnostics pass.
 * @throws {Error} When `tsconfig.json` cannot be parsed or diagnostics report errors.
 * @function checkTsDiagnostics
 * @example
 * await checkTsDiagnostics(ctx, true, Modes.ESM);
 * @memberOf module:utils
 */
export async function checkTsDiagnostics(
  ctx: BuildCompileContext,
  isDev: boolean,
  mode: Modes,
  bundle = false,
  includeTests = false
) {
  const log = ctx.log.for(checkTsDiagnostics);
  let tsConfig;
  try {
    tsConfig = readConfigFile(ctx.log, "./tsconfig.json");
  } catch (e: unknown) {
    throw new Error(`Failed to parse tsconfig.json: ${e}`);
  }

  applyTsConfigProfile(
    tsConfig.options,
    bundle
      ? TsBuildTarget.BUNDLE
      : mode === Modes.ESM
        ? TsBuildTarget.ESM
        : TsBuildTarget.CJS_CHECK,
    isDev,
    includeTests
  );
  tsConfig.fileNames = selectTsFileNames(tsConfig.fileNames, includeTests);

  const program = ts.createProgram(tsConfig.fileNames, tsConfig.options);
  preCheckDiagnostics(ctx.log, program);
  log.verbose(
    `TypeScript checks passed (${bundle ? "bundle" : "normal"} mode).`
  );
}

/**
 * @description Emits TypeScript output for the project in the requested module mode.
 * @summary Reads `tsconfig.json`, applies the matching target profile, and emits files with
 * a relative-specifier rewriting transformer for ESM output. Pre-emit and emit diagnostics
 * are evaluated and errors abort the build.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @param {boolean} isDev - Development mode flag used for source map configuration.
 * @param {Modes} mode - Target module mode (`ESM` or `CJS`).
 * @param {boolean} [bundle=false] - Whether to use the bundle target profile.
 * @param {boolean} [includeTests=false] - Whether to include test files in the program.
 * @returns {Promise<void>} A promise that resolves when emission completes.
 * @throws {Error} When `tsconfig.json` cannot be parsed or diagnostics report errors.
 * @function buildTs
 * @example
 * await buildTs(ctx, true, Modes.ESM);
 * @memberOf module:utils
 */
export async function buildTs(
  ctx: BuildCompileContext,
  isDev: boolean,
  mode: Modes,
  bundle = false,
  includeTests = false
) {
  const log = ctx.log.for(buildTs);
  log.info(
    `Building ${ctx.pkgName} ${ctx.pkgVersion} module (${mode}) in ${isDev ? "dev" : "prod"} mode...`
  );
  let tsConfig;
  try {
    tsConfig = readConfigFile(ctx.log, "./tsconfig.json");
  } catch (e: unknown) {
    throw new Error(`Failed to parse tsconfig.json: ${e}`);
  }

  applyTsConfigProfile(
    tsConfig.options,
    bundle
      ? TsBuildTarget.BUNDLE
      : mode === Modes.ESM
        ? TsBuildTarget.ESM
        : TsBuildTarget.CJS_CHECK,
    isDev,
    includeTests
  );
  tsConfig.fileNames = selectTsFileNames(tsConfig.fileNames, includeTests);

  // For production builds we still keep TypeScript comments (removeComments=false in tsconfig)
  // Bundler/terser will strip comments for production bundles as requested.

  const program = ts.createProgram(tsConfig.fileNames, tsConfig.options);

  const transformations: { before?: any[] } = {};
  if (mode === Modes.ESM) {
    transformations.before = [cjs2Transformer(".js")];
  }

  const emitResult: EmitResult = program.emit(
    undefined,
    undefined,
    undefined,
    undefined,
    transformations
  );

  const allDiagnostics = ts
    .getPreEmitDiagnostics(program)
    .concat(emitResult.diagnostics);

  evalDiagnostics(ctx.log, allDiagnostics);
}

/**
 * @description Compiles the project and derives CommonJS output from ESM when needed.
 * @summary Runs {@link buildTs} and, for a non-bundle CommonJS build, additionally invokes
 * {@link buildCjsFromEsm} to transpile the emitted ESM files into `lib/cjs`.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @param {boolean} isDev - Development mode flag.
 * @param {Modes} mode - Target module mode.
 * @param {boolean} [bundle=false] - Whether this build feeds the bundler.
 * @param {boolean} [includeTests=false] - Whether to include test files in the program.
 * @returns {Promise<void>} A promise that resolves when compilation completes.
 * @throws {Error} When `tsconfig.json` cannot be parsed or diagnostics report errors.
 * @function build
 * @example
 * await build(ctx, false, Modes.CJS);
 * @memberOf module:utils
 */
export async function build(
  ctx: BuildCompileContext,
  isDev: boolean,
  mode: Modes,
  bundle = false,
  includeTests = false
) {
  const log = ctx.log.for(build);
  await buildTs(ctx, isDev, mode, bundle, includeTests);

  log.verbose(
    `Module ${ctx.pkgName} ${ctx.pkgVersion} (${mode}) built in ${isDev ? "dev" : "prod"} mode...`
  );
  if (mode === Modes.CJS && !bundle) await buildCjsFromEsm(ctx, isDev);
}

/**
 * @description Rewrites relative `.js` specifiers in generated code to `.cjs`.
 * @summary Replaces quoted relative `.js` paths (import, export, and require specifiers)
 * with their `.cjs` equivalents while leaving bare specifiers and existing `.cjs`
 * specifiers untouched.
 * @param {string} content - Generated JavaScript source text.
 * @returns {string} The source text with relative `.js` specifiers rewritten to `.cjs`.
 * @function rewriteRelativeJsSpecifiersToCjs
 * @example
 * const out = rewriteRelativeJsSpecifiersToCjs('import "./a.js";');
 * @memberOf module:utils
 */
export function rewriteRelativeJsSpecifiersToCjs(content: string) {
  const replaceSpecifier = (specifier: string) => {
    if (
      !specifier.startsWith("./") &&
      !specifier.startsWith("../") &&
      !specifier.startsWith("/")
    )
      return specifier;
    if (specifier.endsWith(".cjs")) return specifier;
    if (specifier.endsWith(".js")) return specifier.replace(/\.js$/, ".cjs");
    return specifier;
  };

  const quotedSpecifierRegex = /(["'])(\.{1,2}\/[^"']+?)(\1)/g;
  return content.replace(
    quotedSpecifierRegex,
    (_full, quote: string, specifier: string, endQuote: string) =>
      `${quote}${replaceSpecifier(specifier)}${endQuote}`
  );
}

/**
 * @description Generates CommonJS output by transpiling the emitted ESM directory.
 * @summary Traverses `lib/esm`, transpiles each `.js` file to CommonJS into `lib/cjs` as
 * `.cjs`, rewrites relative `.js` specifiers to `.cjs`, and emits or rewrites source maps
 * depending on `isDev`. JSON files are copied alongside the generated output.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @param {boolean} isDev - Whether to inline source maps; otherwise external `.map` files are written.
 * @returns {Promise<void>} A promise that resolves once all CommonJS files are written.
 * @throws {Error} When transpilation reports TypeScript diagnostics.
 * @function buildCjsFromEsm
 * @example
 * await buildCjsFromEsm(ctx, false);
 * @memberOf module:utils
 */
export async function buildCjsFromEsm(
  ctx: BuildCompileContext,
  isDev: boolean
) {
  const log = ctx.log.for(buildCjsFromEsm);
  log.info(
    `Building ${ctx.pkgName} ${ctx.pkgVersion} module (${Modes.CJS}) from ESM output in ${isDev ? "dev" : "prod"} mode...`
  );

  const esmRoot = path.resolve("lib/esm");
  const cjsRoot = path.resolve("lib/cjs");
  fs.mkdirSync(cjsRoot, { recursive: true });

  const esmJsFiles = getAllFiles(
    esmRoot,
    (file) => file.endsWith(".js") && !file.endsWith(".d.js")
  );

  for (const file of esmJsFiles) {
    const relative = path.relative(esmRoot, file);
    const outFile = withExtension(path.join(cjsRoot, relative), ".cjs");
    fs.mkdirSync(path.dirname(outFile), { recursive: true });

    const source = fs.readFileSync(file, "utf8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        sourceMap: !isDev,
        inlineSourceMap: isDev,
        inlineSources: isDev,
        esModuleInterop: true,
      },
      fileName: relative,
      reportDiagnostics: true,
    });

    if (transpiled.diagnostics?.length) {
      evalDiagnostics(ctx.log, transpiled.diagnostics as Diagnostic[]);
    }

    const mapFileName = `${path.basename(outFile)}.map`;
    let rewritten = rewriteRelativeJsSpecifiersToCjs(transpiled.outputText);
    if (transpiled.sourceMapText) {
      rewritten = rewritten.replace(
        /\/\/# sourceMappingURL=[^\n]*(\n?)$/,
        (_match, trailingNewline: string) =>
          `//# sourceMappingURL=${mapFileName}${trailingNewline}`
      );
    }
    fs.writeFileSync(outFile, rewritten, "utf8");

    if (transpiled.sourceMapText) {
      const map = JSON.parse(transpiled.sourceMapText);
      map.file = withExtension(relative, ".cjs");
      map.sources = [relative];
      fs.writeFileSync(`${outFile}.map`, `${JSON.stringify(map)}\n`, "utf8");
    }
  }

  const esmJsonFiles = getAllFiles(esmRoot, (file) => file.endsWith(".json"));
  for (const file of esmJsonFiles) {
    const relative = path.relative(esmRoot, file);
    const outFile = path.join(cjsRoot, relative);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.copyFileSync(file, outFile);
  }
}

/**
 * @description Validates that the project type-checks under NodeNext module resolution.
 * @summary Reads `tsconfig.json`, applies the NodeNext validation profile, creates a program
 * over the selected files, and runs pre-emit diagnostics without emitting output.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @param {boolean} [includeTests=false] - Whether to include test files in the program.
 * @returns {Promise<void>} A promise that resolves when the compatibility check passes.
 * @throws {Error} When `tsconfig.json` cannot be parsed or diagnostics report errors.
 * @function checkNodeNextCompatibility
 * @example
 * await checkNodeNextCompatibility(ctx, false);
 * @memberOf module:utils
 */
export async function checkNodeNextCompatibility(
  ctx: BuildCompileContext,
  includeTests = false
) {
  const log = ctx.log.for(checkNodeNextCompatibility);
  let tsConfig;
  try {
    tsConfig = readConfigFile(ctx.log, "./tsconfig.json");
  } catch (e: unknown) {
    throw new Error(`Failed to parse tsconfig.json: ${e}`);
  }

  applyTsConfigProfile(
    tsConfig.options,
    TsBuildTarget.NODE_NEXT_VALIDATE,
    false,
    includeTests
  );
  tsConfig.fileNames = selectTsFileNames(tsConfig.fileNames, includeTests);

  const program = ts.createProgram(tsConfig.fileNames, tsConfig.options);
  preCheckDiagnostics(ctx.log, program);
  log.verbose("TypeScript NodeNext compatibility check passed.");
}

/**
 * @description Rewrites relative module specifiers in declaration files to portable
 * implementation-extension specifiers.
 * @summary Rewrites path specifiers in `import`/`export ... from`, bare side-effect `import`,
 * dynamic `import()`, and `require()` statements to the implementation extension matching
 * `declarationExtension`: `.mjs` for `.d.mts` output and `.cjs` for `.d.cts` output. Source,
 * declaration, and JavaScript extensions (`.ts`, `.mts`, `.cts`, `.tsx`, `.d.ts`, `.d.mts`,
 * `.d.cts`, `.d.tsx`, `.js`, `.mjs`, `.cjs`, `.jsx`) are replaced with that implementation
 * extension. Relative (`./`, `../`, `.`, `..`) and root-absolute (`/`) path specifiers that
 * resolve to existing directories become `<specifier>/index.mjs` or `<specifier>/index.cjs`,
 * and other extensionless path specifiers receive the implementation extension. Bare package
 * specifiers and `.json` specifiers are preserved unchanged.
 * @param {string} content - Declaration file content to rewrite.
 * @param {".d.mts" | ".d.cts"} declarationExtension - Target declaration extension whose
 * matching implementation extension (`.mjs` or `.cjs`) is written into specifiers.
 * @param {string} sourceFilePath - Path of the declaration file, used to resolve relative
 * directory specifiers.
 * @returns {string} The rewritten declaration content.
 * @function rewriteRelativeDeclarationSpecifiers
 * @example
 * const rewritten = rewriteRelativeDeclarationSpecifiers(dts, ".d.mts", dtsFile);
 * @mermaid
 * %%{init: {'theme': 'base', 'themeVariables': { 'actorBkg': '#e8f1fb', 'actorBorder': '#9db8d6', 'signalColor': '#5b6b8c', 'labelBoxBkgColor': '#f3e8fb', 'labelBoxBorderColor': '#b79ad6', 'noteBkgColor': '#fff6dd', 'noteBorderColor': '#dcc58a', 'activationBkgColor': '#e8f1fb', 'activationBorderColor': '#9db8d6' }}}%%
 * sequenceDiagram
 *   autonumber
 *   participant Caller
 *   participant Rewrite as rewriteRelativeDeclarationSpecifiers
 *   participant FS as fs
 *   Caller->>Rewrite: content, declarationExtension, sourceFilePath
 *   activate Rewrite
 *   Rewrite->>Rewrite: choose .mjs (.d.mts) or .cjs (.d.cts)
 *   Rewrite->>Rewrite: match import, export from, import(), require()
 *   loop each matched specifier
 *     alt bare package or .json
 *       Rewrite->>Rewrite: preserve specifier
 *     else source, declaration, or JavaScript extension
 *       Rewrite->>Rewrite: replace extension with implementation extension
 *     else existing directory
 *       Rewrite->>FS: existsSync/statSync(resolved path)
 *       activate FS
 *       FS-->>Rewrite: is directory
 *       deactivate FS
 *       Rewrite->>Rewrite: resolve to index.mjs or index.cjs in the directory
 *     else extensionless path
 *       Rewrite->>Rewrite: append implementation extension
 *     end
 *   end
 *   Rewrite-->>Caller: rewritten declaration content
 *   deactivate Rewrite
 * @memberOf module:utils
 */
export function rewriteRelativeDeclarationSpecifiers(
  content: string,
  declarationExtension: ".d.mts" | ".d.cts",
  sourceFilePath: string
) {
  const sourceDir = path.dirname(sourceFilePath);
  const importExtension = declarationExtension === ".d.mts" ? ".mjs" : ".cjs";
  const withDeclarationSpecifier = (specifier: string) => {
    if (
      specifier !== "." &&
      specifier !== ".." &&
      !specifier.startsWith("./") &&
      !specifier.startsWith("../") &&
      !specifier.startsWith("/")
    )
      return specifier;
    if (/\.json$/i.test(specifier)) return specifier;
    if (/\.(?:d\.)?(?:mts|cts|ts|tsx)$/i.test(specifier)) {
      return specifier.replace(
        /\.(?:d\.)?(?:mts|cts|ts|tsx)$/i,
        importExtension
      );
    }
    if (/\.(?:mjs|cjs|js|jsx)$/i.test(specifier)) {
      return specifier.replace(/\.(?:mjs|cjs|js|jsx)$/i, importExtension);
    }
    const resolved = path.resolve(sourceDir, specifier);
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        return `${specifier}/index${importExtension}`;
      }
    } catch {
      // ignore and fallback to file specifier
    }
    return `${specifier}${importExtension}`;
  };

  let updated = content.replace(
    /(\b(?:import|export)\b[\s\S]*?\bfrom\s*["'])([^"']+)(["'])/gm,
    (_full, prefix: string, specifier: string, suffix: string) =>
      `${prefix}${withDeclarationSpecifier(specifier)}${suffix}`
  );
  updated = updated.replace(
    /(\bimport\s*["'])([^"']+)(["'])/gm,
    (_full, prefix: string, specifier: string, suffix: string) =>
      `${prefix}${withDeclarationSpecifier(specifier)}${suffix}`
  );
  updated = updated.replace(
    /(\bimport\s*\(\s*["'])([^"']+)(["']\s*\))/gm,
    (_full, prefix: string, specifier: string, suffix: string) =>
      `${prefix}${withDeclarationSpecifier(specifier)}${suffix}`
  );
  updated = updated.replace(
    /(\brequire\s*\(\s*["'])([^"']+)(["']\s*\))/gm,
    (_full, prefix: string, specifier: string, suffix: string) =>
      `${prefix}${withDeclarationSpecifier(specifier)}${suffix}`
  );
  return updated;
}

/**
 * @description Generates `.d.mts` and `.d.cts` copies of every declaration file.
 * @summary Scans `lib/types` for `.d.ts` files and writes sibling `.d.mts` and `.d.cts`
 * files with path specifiers rewritten to the matching implementation extension: `.mjs`
 * in `.d.mts` files and `.cjs` in `.d.cts` files.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @returns {void}
 * @function emitDualDeclarationFiles
 * @example
 * emitDualDeclarationFiles(ctx);
 * @memberOf module:utils
 */
export function emitDualDeclarationFiles(ctx: BuildCompileContext) {
  const log = ctx.log.for(emitDualDeclarationFiles);
  const typesRoot = path.resolve("lib/types");
  if (!fs.existsSync(typesRoot)) return;

  const typeFiles = getAllFiles(typesRoot, (file) => file.endsWith(".d.ts"));
  for (const dtsFile of typeFiles) {
    const content = fs.readFileSync(dtsFile, "utf8");
    const dMts = dtsFile.replace(/\.d\.ts$/i, ".d.mts");
    const dCts = dtsFile.replace(/\.d\.ts$/i, ".d.cts");
    fs.writeFileSync(
      dMts,
      rewriteRelativeDeclarationSpecifiers(content, ".d.mts", dtsFile),
      "utf8"
    );
    fs.writeFileSync(
      dCts,
      rewriteRelativeDeclarationSpecifiers(content, ".d.cts", dtsFile),
      "utf8"
    );
  }

  log.verbose(`Generated ${typeFiles.length * 2} dual declaration files.`);
}

/**
 * @description Removes legacy `.d.ts` and `.d.ts.map` declaration files.
 * @summary Deletes remaining single-extension declaration artifacts from `lib/types` after
 * dual declaration files have been generated; unlink failures are ignored.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @returns {void}
 * @function removeLegacyDeclarationFiles
 * @example
 * removeLegacyDeclarationFiles(ctx);
 * @memberOf module:utils
 */
export function removeLegacyDeclarationFiles(ctx: BuildCompileContext) {
  const log = ctx.log.for(removeLegacyDeclarationFiles);
  const typesRoot = path.resolve("lib/types");
  if (!fs.existsSync(typesRoot)) return;

  const legacyFiles = getAllFiles(
    typesRoot,
    (file) => file.endsWith(".d.ts") || file.endsWith(".d.ts.map")
  );
  for (const legacyFile of legacyFiles) {
    try {
      fs.unlinkSync(legacyFile);
    } catch {
      // ignore stale or already-removed files
    }
  }

  log.verbose(`Removed ${legacyFiles.length} legacy declaration files.`);
}

/**
 * @description Updates `package.json` exports with dual ESM/CJS type conditions.
 * @summary Projects each object export entry into `import` and `require` branches whose
 * `types` point at the generated `.d.mts` and `.d.cts` files and whose runtime targets point
 * at `lib/esm` and `lib/cjs`, while preserving the top-level `default` entry. Also rewrites
 * the top-level `types` path to `.d.mts`.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @returns {void}
 * @function updatePackageJsonDualTypeExports
 * @example
 * updatePackageJsonDualTypeExports(ctx);
 * @memberOf module:utils
 */
export function updatePackageJsonDualTypeExports(ctx: BuildCompileContext) {
  const log = ctx.log.for(updatePackageJsonDualTypeExports);
  const packageJsonPath = path.resolve("package.json");
  if (!fs.existsSync(packageJsonPath)) return;

  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  const exportsField = pkg?.exports;
  if (!exportsField || typeof exportsField !== "object") return;

  const toDualTypePath = (typesPath: string, ext: ".d.mts" | ".d.cts") =>
    typesPath.replace(/\.d\.(ts|mts|cts)$/i, ext);
  const esmToCjsRuntimePath = (runtimePath?: string) => {
    if (!runtimePath) return undefined;
    if (runtimePath.includes("/lib/esm/")) {
      return runtimePath
        .replace("/lib/esm/", "/lib/cjs/")
        .replace(/\.js$/i, ".cjs");
    }
    return runtimePath;
  };
  const esmToTypesPath = (
    runtimePath?: string,
    ext: ".d.mts" | ".d.cts" = ".d.mts"
  ) => {
    if (!runtimePath) return undefined;
    if (runtimePath.includes("/lib/esm/")) {
      return runtimePath
        .replace("/lib/esm/", "/lib/types/")
        .replace(/\.js$/i, ext);
    }
    return undefined;
  };
  const getDefaultEntry = (value: unknown) => {
    if (typeof value === "string") return value;
    if (
      value &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).default === "string"
    ) {
      return (value as Record<string, string>).default;
    }
    return undefined;
  };
  const getTypesEntry = (value: unknown) => {
    if (
      value &&
      typeof value === "object" &&
      typeof (value as Record<string, unknown>).types === "string"
    ) {
      return (value as Record<string, string>).types;
    }
    return undefined;
  };

  const updatedExports: Record<string, any> = {};
  for (const [subpath, target] of Object.entries(exportsField)) {
    if (!target || typeof target !== "object" || Array.isArray(target)) {
      updatedExports[subpath] = target;
      continue;
    }

    const targetObj = target as Record<string, any>;
    const importEntry = getDefaultEntry(targetObj.import);
    const requireEntryRaw = getDefaultEntry(targetObj.require);
    const requireEntry =
      requireEntryRaw && requireEntryRaw.includes("/lib/esm/")
        ? esmToCjsRuntimePath(requireEntryRaw)
        : requireEntryRaw || esmToCjsRuntimePath(importEntry);
    const defaultEntry = getDefaultEntry(targetObj.default);
    const rootTypes =
      (typeof targetObj.types === "string" ? targetObj.types : undefined) ||
      getTypesEntry(targetObj.import);
    const esmTypes =
      rootTypes && /\.d\.(ts|mts|cts)$/i.test(rootTypes)
        ? toDualTypePath(rootTypes, ".d.mts")
        : getTypesEntry(targetObj.import) ||
          esmToTypesPath(importEntry, ".d.mts");
    const cjsTypes =
      rootTypes && /\.d\.(ts|mts|cts)$/i.test(rootTypes)
        ? toDualTypePath(rootTypes, ".d.cts")
        : getTypesEntry(targetObj.require) ||
          esmToTypesPath(importEntry, ".d.cts");

    updatedExports[subpath] = {
      ...(importEntry
        ? {
            import: {
              ...(esmTypes ? { types: esmTypes } : {}),
              default: importEntry,
            },
          }
        : {}),
      ...(requireEntry
        ? {
            require: {
              ...(cjsTypes ? { types: cjsTypes } : {}),
              default: requireEntry,
            },
          }
        : {}),
      ...(defaultEntry || importEntry
        ? { default: defaultEntry || importEntry }
        : {}),
    };
  }

  pkg.exports = updatedExports;
  if (typeof pkg.types === "string" && /\.d\.(ts|mts|cts)$/i.test(pkg.types)) {
    pkg.types = pkg.types.replace(/\.d\.(ts|mts|cts)$/i, ".d.mts");
  }

  fs.writeFileSync(
    packageJsonPath,
    JSON.stringify(pkg, null, 2) + "\n",
    "utf8"
  );
  log.verbose("Updated package.json exports with import/require type conditions.");
}

/**
 * @description Emits declaration files and finalizes dual ESM/CJS type packaging.
 * @summary Compiles declaration output into `lib/types`, evaluates diagnostics, generates
 * dual `.d.mts`/`.d.cts` declarations, removes legacy `.d.ts` files, and updates
 * `package.json` type export conditions.
 * @param {BuildCompileContext} ctx - Build context with logger and package identity.
 * @param {boolean} isDev - Development mode flag used for source map configuration.
 * @param {boolean} [includeTests=false] - Whether to include test files in the program.
 * @returns {Promise<void>} A promise that resolves when declarations and exports are finalized.
 * @throws {Error} When `tsconfig.json` cannot be parsed or diagnostics report errors.
 * @function buildTypes
 * @example
 * await buildTypes(ctx, false);
 * @memberOf module:utils
 */
export async function buildTypes(
  ctx: BuildCompileContext,
  isDev: boolean,
  includeTests = false
) {
  const log = ctx.log.for(buildTypes);
  log.info(`Building ${ctx.pkgName} ${ctx.pkgVersion} declaration files...`);
  let tsConfig;
  try {
    tsConfig = readConfigFile(ctx.log, "./tsconfig.json");
  } catch (e: unknown) {
    throw new Error(`Failed to parse tsconfig.json: ${e}`);
  }

  applyTsConfigProfile(
    tsConfig.options,
    TsBuildTarget.TYPES,
    isDev,
    includeTests
  );
  tsConfig.fileNames = selectTsFileNames(tsConfig.fileNames, includeTests);

  const program = ts.createProgram(tsConfig.fileNames, tsConfig.options);
  const emitResult = program.emit();
  const allDiagnostics = ts
    .getPreEmitDiagnostics(program)
    .concat(emitResult.diagnostics);
  evalDiagnostics(ctx.log, allDiagnostics);
  emitDualDeclarationFiles(ctx);
  removeLegacyDeclarationFiles(ctx);
  updatePackageJsonDualTypeExports(ctx);
}
