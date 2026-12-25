import fs from "fs";
import path from "path";
import { getPackage } from "../../../utils";

/**
 * @description Normalizes a comma-separated list or array of strings.
 * @summary Splits a comma-separated string (or trims each entry of an array), removes
 * empty entries, and returns the resulting list. Used for `--includes` and `--externals`.
 * @param {string | string[]} [input] - Comma-separated string or array of values.
 * @returns {string[]} The trimmed, non-empty list of values.
 * @function parseList
 * @example
 * parseList("react, react-dom"); // ["react", "react-dom"]
 * @memberOf module:utils
 */
export function parseList(input?: string | string[]): string[] {
  if (!input) return [];
  if (Array.isArray(input))
    return input.map((i) => `${i}`.trim()).filter(Boolean);
  return `${input}`
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * @description Converts an npm package name into a valid JavaScript global identifier.
 * @summary Strips the leading `@` scope marker, splits the remainder on `/`, `-`, `_`, and `.`,
 * then camel-cases the parts so Rollup's UMD `globals` mapping is valid.
 * @param {string} name - The npm package name to convert.
 * @returns {string} A camel-cased global identifier derived from the package name.
 * @function packageToGlobal
 * @example
 * packageToGlobal("@decaf-ts/logging"); // "decafTsLogging"
 * @memberOf module:utils
 */
export function packageToGlobal(name: string): string {
  // Remove scope and split by non-alphanumeric chars, then camelCase
  const withoutScope = name.replace(/^@/, "");
  const parts = withoutScope.split(/[/\-_.]+/).filter(Boolean);
  return parts
    .map((p, i) =>
      i === 0
        ? p.replace(/[^a-zA-Z0-9]/g, "")
        : `${p.charAt(0).toUpperCase()}${p.slice(1)}`
    )
    .join("");
}

/**
 * @description Collects the dependency names declared by the current package.
 * @summary Reads `dependencies`, `peerDependencies`, and `devDependencies` from the package
 * in the current working directory, falling back to the package next to this source file
 * when the working-directory package declares no dependencies. Duplicate names are removed.
 * @returns {string[]} Unique dependency names across prod, peer, and dev dependencies.
 * @function getPackageDependencies
 * @example
 * const deps = getPackageDependencies();
 * @memberOf module:utils
 */
export function getPackageDependencies(): string[] {
  // Try the current working directory first
  let pkg: any;
  try {
    pkg = getPackage(process.cwd()) as any;
  } catch {
    pkg = undefined;
  }

  // If no dependencies found in cwd, try the package next to this source file (fallback for tests)
  try {
    const hasDeps =
      pkg &&
      (Object.keys(pkg.dependencies || {}).length > 0 ||
        Object.keys(pkg.devDependencies || {}).length > 0 ||
        Object.keys(pkg.peerDependencies || {}).length > 0);
    if (!hasDeps) {
      const fallbackDir = path.resolve(__dirname, "../../..");
      try {
        pkg = getPackage(fallbackDir) as any;
      } catch {
        // ignore and keep pkg as-is
      }
    }
  } catch {
    // ignore
  }

  const deps = Object.keys((pkg && pkg.dependencies) || {});
  const peer = Object.keys((pkg && pkg.peerDependencies) || {});
  const dev = Object.keys((pkg && pkg.devDependencies) || {});
  return Array.from(new Set([...deps, ...peer, ...dev]));
}

/**
 * @description Builds TypeScript type path mappings for installed dependency exports.
 * @summary Inspects each dependency's `package.json` `exports` map and records a mapping
 * from the normalized module specifier to the declared `types` target (mirroring wildcard
 * exports so deep-typed imports resolve). Missing or malformed packages are skipped.
 * @param {string} [cwd=process.cwd()] - Project directory containing `node_modules`.
 * @param {string[]} [deps=getPackageDependencies()] - Dependency names to map.
 * @returns {Record<string, string[]>} Mapping of import specifier to relative type paths.
 * @function buildExportsTypePathMappings
 * @example
 * const paths = buildExportsTypePathMappings(process.cwd(), ["@decaf-ts/logging"]);
 * @memberOf module:utils
 */
export function buildExportsTypePathMappings(
  cwd: string = process.cwd(),
  deps: string[] = getPackageDependencies()
): Record<string, string[]> {
  const mappings: Record<string, string[]> = {};

  for (const dep of deps) {
    const pkgPath = path.join(cwd, "node_modules", dep, "package.json");
    if (!fs.existsSync(pkgPath)) continue;

    let pkg: any;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    } catch {
      continue;
    }

    const exportsField = pkg?.exports;
    if (!exportsField || typeof exportsField !== "object") continue;

    for (const [subpath, target] of Object.entries(exportsField)) {
      if (!target || typeof target !== "object") continue;
      const typesPath = (target as any).types;
      if (typeof typesPath !== "string" || !typesPath.length) continue;

      const normalizedSubpath = String(subpath).replace(/^\.\//, "");
      const normalizedSpecifier =
        subpath === "." ? dep : `${dep}/${normalizedSubpath}`;
      const normalizedTypesPath = `./node_modules/${dep}/${typesPath.replace(/^\.\//, "")}`;
      mappings[normalizedSpecifier] = [normalizedTypesPath];

      // Mirror wildcard export mappings so TypeScript can resolve deep import types.
      if (
        normalizedSubpath.endsWith("/*") &&
        normalizedTypesPath.endsWith("/*")
      ) {
        const specifierNoWildcard = normalizedSpecifier.slice(0, -2);
        const typesNoWildcard = normalizedTypesPath.slice(0, -2);
        if (specifierNoWildcard && typesNoWildcard) {
          mappings[specifierNoWildcard] = [typesNoWildcard];
        }
      }
    }
  }

  return mappings;
}

/**
 * @description Placeholder token replaced with the package version during the build.
 * @summary `##VERSION##` marker matched and substituted by the build-scripts patch step.
 * @const VERSION_STRING
 * @memberOf module:utils
 */
export const VERSION_STRING = "##VERSION##";

/**
 * @description Placeholder token replaced with the short commit hash during the build.
 * @summary `##COMMIT##` marker matched and substituted by the build-scripts patch step.
 * @const COMMIT_STRING
 * @memberOf module:utils
 */
export const COMMIT_STRING = "##COMMIT##";

/**
 * @description Placeholder token replaced with the full version string during the build.
 * @summary `##FULL_VERSION##` marker matched and substituted by the build-scripts patch step.
 * @const FULL_VERSION_STRING
 * @memberOf module:utils
 */
export const FULL_VERSION_STRING = "##FULL_VERSION##";

/**
 * @description Placeholder token replaced with the package name during the build.
 * @summary `##PACKAGE##` marker matched and substituted by the build-scripts patch step.
 * @const PACKAGE_STRING
 * @memberOf module:utils
 */
export const PACKAGE_STRING = "##PACKAGE##";

/**
 * @description Placeholder token replaced with the zipped package size during docs generation.
 * @summary `##PACKAGE_SIZE##` marker patched into the README with the computed `dist` size.
 * @const PACKAGE_SIZE_STRING
 * @memberOf module:utils
 */
export const PACKAGE_SIZE_STRING = "##PACKAGE_SIZE##";

/**
 * @description Output module modes used by the build pipeline.
 * @summary Selects the TypeScript module target for ESM (`es2022`) or CommonJS (`commonjs`)
 * compilation output.
 * @enum {string}
 * @memberOf module:utils
 */
export enum Modes {
  /** CommonJS module output (`commonjs`). */
  CJS = "commonjs",
  /** ES module output (`es2022`). */
  ESM = "es2022",
}

/**
 * @description Build stages selectable for the build-scripts pipeline.
 * @summary Controls whether only compilation, only bundling, or both stages run.
 * @enum {string}
 * @memberOf module:utils
 */
export enum BuildMode {
  /** Compile TypeScript output (`lib`) only. */
  BUILD = "build",
  /** Bundle output (`dist`) only. */
  BUNDLE = "bundle",
  /** Run both the compilation and bundling stages. */
  ALL = "all",
}

/**
 * @description TypeScript build targets applied by the compiler profile helper.
 * @summary Names each compiler configuration profile: ESM emit, CJS compatibility check,
 * declaration emit, NodeNext validation, and bundling.
 * @enum {string}
 * @memberOf module:utils
 */
export enum TsBuildTarget {
  /** Emit ES modules to `lib/esm`. */
  ESM = "esm",
  /** Type-check CommonJS compatibility without emitting. */
  CJS_CHECK = "cjs-check",
  /** Emit declaration files to `lib/types`. */
  TYPES = "types",
  /** Validate NodeNext module resolution without emitting. */
  NODE_NEXT_VALIDATE = "nodenext-validate",
  /** Configure the compiler for bundling into `dist`. */
  BUNDLE = "bundle",
}

/**
 * @description Option descriptors accepted by the build-scripts command.
 * @summary Maps each build-scripts flag name (`prod`, `dev`, `buildMode`, `includes`,
 * `externals`, `docs`, `commands`, `entry`, `banner`, `validateNodeNext`, `includeTests`)
 * to its `type` and `default`, used when normalizing command answers.
 * @type {Object}
 * @property {Object} prod - Production build flag (`boolean`, default `false`).
 * @property {Object} dev - Development build flag (`boolean`, default `false`).
 * @property {Object} buildMode - Selected build stage (`string`, default `"all"`).
 * @property {Object} includes - Comma-separated bundle includes (`string`, default `""`).
 * @property {Object} externals - Comma-separated bundle externals (`string`, default `""`).
 * @property {Object} docs - Documentation generation flag (`boolean`, default `false`).
 * @property {Object} commands - Include the CLI commands bundle (`boolean`, default `false`).
 * @property {Object} entry - Entry file override (`string`, default `"./src/index.ts"`).
 * @property {Object} banner - Banner display flag (`boolean`, default `false`).
 * @property {Object} validateNodeNext - Validate NodeNext compatibility (`boolean`, default `false`).
 * @property {Object} includeTests - Include test files in compilation (`boolean`, default `false`).
 * @memberOf module:utils
 */
export const options = {
  prod: {
    type: "boolean",
    default: false,
  },
  dev: {
    type: "boolean",
    default: false,
  },
  buildMode: {
    type: "string",
    default: BuildMode.ALL,
  },
  includes: {
    type: "string",
    default: "",
  },
  externals: {
    type: "string",
    default: "",
  },
  docs: {
    type: "boolean",
    default: false,
  },
  commands: {
    type: "boolean",
    default: false,
  },
  entry: {
    type: "string",
    default: "./src/index.ts",
  },
  banner: {
    type: "boolean",
    default: false,
  },
  validateNodeNext: {
    type: "boolean",
    default: false,
  },
  includeTests: {
    type: "boolean",
    default: false,
  },
};
