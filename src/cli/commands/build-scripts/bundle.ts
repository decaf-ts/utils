import path from "path";
import type { InputOptions, OutputOptions, RollupBuild } from "rollup";
import typescript from "@rollup/plugin-typescript";
import commonjs from "@rollup/plugin-commonjs";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import json from "@rollup/plugin-json";
import { builtinModules } from "module";
import { Logger } from "@decaf-ts/logging";
import { listNodeModulesPackages } from "../../../utils";
import {
  getPackageDependencies,
  Modes,
  packageToGlobal,
  parseList,
} from "./helpers";
import { resolveRelativeSourceCandidate } from "./transforms";
import { checkTsDiagnostics } from "./compile";

/**
 * @description Context for bundling a project with Rollup.
 * @summary Supplies the logger and package identity used for diagnostics and output naming.
 * @typedef {Object} BuildBundleContext
 * @property {Logger} log - Logger used to report bundling progress.
 * @property {string} pkgName - Unscoped package name; also the default bundle global name.
 * @property {string} pkgVersion - Package version used in diagnostics.
 * @memberOf module:utils
 */
export type BuildBundleContext = {
  log: Logger;
  pkgName: string;
  pkgVersion: string;
};

/**
 * @description Bundles the project with Rollup into the `dist` (or `bin`) directory.
 * @summary Type-checks the bundling configuration, normalizes includes and externals
 * (defaulting externals to installed packages), configures TypeScript, JSON, CommonJS,
 * node-resolve, and optional terser plugins, then writes ESM, CJS, or UMD output with the
 * requested source map mode. Relative source specifiers are resolved through a custom
 * resolver plugin.
 * @param {BuildBundleContext} ctx - Bundle context with logger and package identity.
 * @param {Modes} mode - Output module mode (`ESM` or `CJS`).
 * @param {boolean} isDev - Development mode: inline source maps and unminified output.
 * @param {boolean} isLib - When `true`, emits a CJS library bundle into `bin`.
 * @param {string} [entryFile="./src/index.ts"] - Entry module for the bundle.
 * @param {string} [nameOverride=ctx.pkgName] - Output file name stem and UMD global name.
 * @param {string | string[]} [externalsArg] - Explicit externals; discovered from `node_modules` or `package.json` when omitted.
 * @param {string | string[]} [includeArg] - Dependencies to inline into the bundle.
 * @returns {Promise<void>} A promise that resolves when the bundle has been written.
 * @throws {Error} When TypeScript diagnostics fail or Rollup fails to bundle.
 * @function bundleProject
 * @example
 * await bundleProject(ctx, Modes.ESM, true, false, "./src/index.ts");
 * @memberOf module:utils
 */
export async function bundleProject(
  ctx: BuildBundleContext,
  mode: Modes,
  isDev: boolean,
  isLib: boolean,
  entryFile: string = "./src/index.ts",
  nameOverride: string = ctx.pkgName,
  externalsArg?: string | string[],
  includeArg: string | string[] = [
    "prompts",
    "styled-string-builder",
    "typed-object-accumulator",
    "@decaf-ts/logging",
  ]
) {
  // Run a TypeScript-only diagnostic check for the bundling configuration and fail fast on any errors.
  await checkTsDiagnostics(ctx, isDev, mode, true);
  const isEsm = mode === Modes.ESM;
  const pkgName = ctx.pkgName;
  const log = ctx.log;

  // normalize include and externals
  const include = Array.from(
    new Set([...(parseList(includeArg) as string[])])
  );
  let externalsList = parseList(externalsArg);
  if (externalsList.length === 0) {
    // if no externals specified, list top-level packages in node_modules (expand scopes)
    try {
      externalsList = listNodeModulesPackages(
        path.join(process.cwd(), "node_modules")
      );
    } catch {
      // fallback to package.json dependencies if listing fails or yields nothing
    }
    if (!externalsList || externalsList.length === 0) {
      externalsList = getPackageDependencies();
    }
  }

  const ext = Array.from(
    new Set([
      // builtins and always external runtime deps
      ...(function builtinList(): string[] {
        try {
          return (
            Array.isArray(builtinModules) ? builtinModules : []
          ) as string[];
        } catch {
          // fallback to a reasonable subset if `builtinModules` is unavailable
          return [
            "fs",
            "path",
            "process",
            "child_process",
            "util",
            "https",
            "http",
            "os",
            "stream",
            "crypto",
            "zlib",
            "net",
            "tls",
            "url",
            "querystring",
            "assert",
            "events",
            "tty",
            "dns",
            "querystring",
          ];
        }
      })(),
      ...externalsList,
    ])
  );

  // For plugin-typescript we want it to emit source maps (not inline) so Rollup can
  // decide whether to inline or emit external files. The Rollup output.sourcemap
  // controls final map placement. Do NOT set a non-standard `sourcemap` field on
  // the rollup input options (Rollup will reject it).
  const rollupSourceMapOutput: false | true | "inline" | "hidden" = isDev
    ? "inline"
    : true;

  const plugins = [
    {
      name: "resolve-dotted-relative-imports",
      resolveId(source: string, importer?: string) {
        if (!importer) return null;
        return resolveRelativeSourceCandidate(source, importer);
      },
    },
    typescript({
      compilerOptions: {
        module: "esnext",
        declaration: false,
        outDir: isLib ? "bin" : "dist",
        // For dev bundles emit inline source maps (no separate .map files).
        // For prod bundles emit external maps so Rollup can write them to disk.
        sourceMap: isDev ? false : true,
        inlineSourceMap: isDev ? true : false,
        inlineSources: isDev ? true : false,
      },
      include: ["src/**/*.ts"],
      exclude: ["node_modules", "**/*.spec.ts"],
      tsconfig: "./tsconfig.json",
    }),
    json(),
  ];

  if (isLib) {
    plugins.push(
      commonjs({
        include: [],
        exclude: externalsList,
      }),
      nodeResolve({
        extensions: [
          ".mjs",
          ".js",
          ".json",
          ".node",
          ".ts",
          ".mts",
          ".cts",
          ".tsx",
        ],
        resolveOnly: include,
      })
    );
  }

  // production minification: add terser last so it sees prior source maps
  try {
    const terserMod: any = await import("@rollup/plugin-terser");
    const terserFn =
      (terserMod && terserMod.terser) || terserMod.default || terserMod;

    const terserOptionsDev: any = {
      parse: { ecma: 2020 },
      compress: false,
      mangle: false,
      format: {
        comments: false,
        beautify: true,
      },
    };

    const terserOptionsProd: any = {
      parse: { ecma: 2020 },
      compress: {
        ecma: 2020,
        passes: 5,
        drop_console: true,
        drop_debugger: true,
        toplevel: true,
        module: isEsm,
        unsafe: true,
        unsafe_arrows: true,
        unsafe_comps: true,
        collapse_vars: true,
        reduce_funcs: true,
        reduce_vars: true,
      },
      mangle: {
        toplevel: true,
      },
      format: {
        comments: false,
        ascii_only: true,
      },
      toplevel: true,
    };

    plugins.push(terserFn(isDev ? terserOptionsDev : terserOptionsProd));
  } catch {
    // if terser isn't available, ignore
  }

  const input: InputOptions = {
    input: entryFile,
    plugins: plugins,
    external: ext,
    onwarn: undefined,
    // enable tree-shaking for production bundles
    treeshake: !isDev,
  } as any;

  // prepare output globals mapping for externals
  const globals: Record<string, string> = {};
  // include all externals and builtins (ext) so Rollup won't guess names for builtins
  ext.forEach((e) => {
    globals[e] = packageToGlobal(e);
  });

  const outputDir = isLib ? "bin" : "dist";
  const entryFileName = `${nameOverride ? nameOverride : `.bundle.${!isDev ? "min" : ""}`}${isEsm ? ".js" : ".cjs"}`;
  const outputs: OutputOptions[] = [
    {
      dir: outputDir,
      entryFileNames: entryFileName,
      format: isLib ? "cjs" : isEsm ? "esm" : "umd",
      name: pkgName,
      esModule: isEsm,
      // output sourcemap: inline for dev, external for prod
      sourcemap: rollupSourceMapOutput,
      globals: globals,
      exports: "auto",
    },
  ];

  try {
    const { rollup } = (await import("rollup")) as typeof import("rollup");
    const bundle = await rollup(input as any);
    // only log watchFiles at verbose level to avoid noisy console output
    log.verbose(bundle.watchFiles);
    async function generateOutputs(bundle: RollupBuild) {
      for (const outputOptions of outputs) {
        await bundle.write(outputOptions);
      }
    }

    try {
      await generateOutputs(bundle);
    } finally {
      await bundle.close();
    }
  } catch (e: unknown) {
    throw new Error(`Failed to bundle: ${e}`);
  }
}
