import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { LoggingConfig } from "@decaf-ts/logging";
import { Command } from "../command";
import { DefaultCommandValues } from "../constants";
import { withCommonOptions } from "../options";
import { readGitModulesDeep } from "./modules.command";
import { printCommandHelp } from "./help.command";

const DEFAULT_EXCLUDES = ["@decaf-ts/utils", "@decaf-ts/logging"];
const DECAF_SCOPE = "@decaf-ts/";

const options = {
  maxTraversal: {
    type: "string",
    default: "2",
  },
  excludes: {
    type: "string",
    multiple: true,
  },
  include: {
    type: "string",
    multiple: true,
    default: [],
  },
  onlyModules: {
    type: "string",
    multiple: true,
    default: [],
  },
  packages: {
    type: "string",
    multiple: true,
    default: [],
  },
  mainPackagePath: {
    type: "string",
    default: "",
  },
  decafSourcePath: {
    type: "string",
    default: "",
  },
  hub: {
    type: "string",
    default: "",
  },
  operation: {
    type: "string",
    default: "link",
  },
};

function getScope(packageName: string): string {
  return packageName.split("/")[0] || "";
}

function getPackageName(packageName: string): string {
  return packageName.split("/")[1] || packageName;
}

function getDependencyList(pkg: Record<string, any>): string[] {
  return [
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
    ...Object.keys(pkg.peerDependencies || {}),
  ];
}

function normalizeList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => `${item}`.trim()).filter(Boolean);
  }
  if (typeof value === "string" && value.length > 0) {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function matchesPattern(value: string, pattern: string): boolean {
  if (pattern.includes("*")) {
    const escaped = pattern
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\\*/g, ".*");
    const regex = new RegExp(`^${escaped}$`);
    return regex.test(value);
  }

  return (
    value === pattern ||
    path.basename(value) === pattern ||
    value.endsWith(`/${pattern}`)
  );
}

function readPackageJson(filePath: string): Record<string, any> | undefined {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, any>;
  } catch {
    return undefined;
  }
}

function readInstalledPackages(moduleRoot: string): string[] {
  const lockPath = path.join(moduleRoot, "package-lock.json");
  let lock: Record<string, any>;
  try {
    lock = JSON.parse(fs.readFileSync(lockPath, "utf8")) as Record<string, any>;
  } catch {
    return [];
  }
  const packages = lock.packages as Record<string, unknown> | undefined;
  if (!packages) return [];
  const prefix = "node_modules/";
  return Object.keys(packages)
    .filter(
      (key) =>
        key.startsWith(prefix) &&
        !key.slice(prefix.length).includes("/node_modules/")
    )
    .map((key) => key.slice(prefix.length));
}

function isWithin(parent: string, candidate: string): boolean {
  const rel = path.relative(parent, candidate);
  return !rel || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isDecafDependency(dependency: string): boolean {
  return dependency.startsWith(DECAF_SCOPE);
}

/**
 * @description Detects whether a resolved dependency source lives inside an installed `node_modules` tree.
 * @summary Splits the source directory on the platform path separator and checks for a
 * `node_modules` segment. The npm-link whole-package fallback uses this to distinguish a
 * package installed from the registry (which can be linked whole when it ships no
 * `lib`/`dist` output, for example every `@nestjs/*` package) from a local workspace
 * module that is simply not built yet.
 * @param {string} sourceDir - Resolved dependency source directory (the dependency's own
 * directory, before appending `lib`/`dist`).
 * @return {boolean} `true` when any path segment is `node_modules`, `false` otherwise.
 * @function isInstalledPackageSource
 * @memberOf module:utils
 */
function isInstalledPackageSource(sourceDir: string): boolean {
  return sourceDir.split(path.sep).includes("node_modules");
}

/**
 * @description Validates that a dependency identifier is a well-formed npm package name.
 * @summary A linkable dependency must be either a single unscoped name or one `@scope`
 * segment followed by a name. Empty, `.`, and `..` segments, absolute paths, and
 * backslashes are rejected, so a dependency key read from `package.json`, the lockfile, or
 * a `--packages` match can never collapse into a path outside the consuming module's
 * `node_modules` tree when the command derives link and delete locations from it.
 * @param {string} dependency - Dependency identifier to validate.
 * @return {boolean} `true` when the identifier is a safe, well-formed npm package name.
 * @function isLinkableDependencyName
 * @memberOf module:utils
 */
function isLinkableDependencyName(dependency: string): boolean {
  if (!dependency || path.isAbsolute(dependency) || dependency.includes("\\")) {
    return false;
  }
  const isValidSegment = (segment: string) =>
    segment.length > 0 && segment !== "." && segment !== "..";
  const segments = dependency.split("/");
  if (segments.length === 1) {
    return isValidSegment(segments[0]);
  }
  if (segments.length === 2) {
    return (
      segments[0].startsWith("@") &&
      segments[0].length > 1 &&
      isValidSegment(segments[1])
    );
  }
  return false;
}

/**
 * @class NpmLinkCommand
 * @extends {Command}
 * @description Links or unlinks package outputs across git submodule workspaces.
 * @summary Discovers dependencies from each selected module's `package.json` and
 * `package-lock.json`, resolves every linkable dependency to its local source (honoring
 * `--hub` centering, `--decafSourcePath`, and `--onlyModules` eligibility), then symlinks
 * either the source's `lib`/`dist` output or, for an installed package that ships no such
 * output, the whole package directory into the consuming module. `--hub` forces every other
 * module to resolve linked dependencies through the hub's single physical copy so a
 * workspace shares one instance; installed packages without a `lib`/`dist` output (for
 * example every `@nestjs/*` package) are linked whole for exactly that reason, while a local
 * module whose output is merely missing is skipped instead of linked. The `unlink`
 * operation removes the links and reinstalls dependencies through `npm run do-install`;
 * any other operation is passed through to npm in each selected module.
 * @memberOf module:utils
 */
export class NpmLinkCommand extends Command<typeof options, void> {
  /**
   * @static
   * @description Declarative CLI metadata for the `npm-link` command.
   * @summary Defines the command flags, help text, and shared options.
   * @type {CommandDefinition}
   */
  static override definition = withCommonOptions(
    {
      name: "npm-link",
      description: "link or relink decaf-ts package internals across modules",
      options: [
        {
          name: "maxTraversal",
          flag: "--max-traversal <depth>",
          description: "How many nested .gitmodules levels to traverse",
          type: "string",
          defaultValue: "2",
        },
        {
          name: "excludes",
          flag: "--excludes <items...>",
          description:
            "Dependency names or patterns to ignore while linking/unlinking",
          type: "string[]",
          defaultValue: ["@decaf-ts/utils", "@decaf-ts/logging"],
        },
        {
          name: "include",
          flag: "--include <items...>",
          description: "Module names or paths to target explicitly",
          type: "string[]",
        },
        {
          name: "operation",
          flag: "--operation <name>",
          description:
            "Operation to run in each module (link, unlink, install, etc.)",
          type: "string",
        },
      ],
      helpAfter:
        "\n`link` creates symlinks for decaf-ts dependencies, `unlink` removes those links and reinstalls, and any other operation is passed through to npm in each selected module.",
    },
    "Show npm-link command version"
  );

  constructor() {
    super("NpmLinkCommand", options);
  }

  protected override help(): void {
    printCommandHelp(
      this.log,
      "npm-link",
      "Link or unlink package outputs across git submodule workspaces.",
      "npm-link [options]",
      [
        {
          flag: "--maxTraversal <depth>",
          description: "How many nested .gitmodules levels to traverse",
          defaultValue: "2",
        },
        {
          flag: "--excludes <items...>",
          description:
            "Dependency names or patterns to ignore. Pass an empty string to clear the default excludes",
          defaultValue: "@decaf-ts/utils,@decaf-ts/logging",
        },
        {
          flag: "--include <items...>",
          description: "Module names or paths to target explicitly",
        },
        {
          flag: "--onlyModules <items...>",
          description:
            "Isolate the run to these modules: only they are processed and only their sources may be linked. Any other dependency keeps its installed registry version",
        },
        {
          flag: "--packages <items...>",
          description:
            "Additional non-scoped packages to link from --mainPackagePath or --decafSourcePath",
        },
        {
          flag: "--mainPackagePath <path>",
          description:
            "Source root for --packages dependencies (e.g. brain/node_modules/@decaf-ts)",
        },
        {
          flag: "--decafSourcePath <path>",
          description:
            "Path to a decaf source checkout; @decaf-ts/* links point at the source itself",
        },
        {
          flag: "--hub <module>",
          description:
            "Module that centers the linked dependencies; every other module resolves them through the hub's node_modules",
        },
        {
          flag: "--operation <name>",
          description: "Operation to run in each module",
          defaultValue: "link",
        },
        {
          flag: "-h, --help",
          description: "Show this help text and exit",
        },
      ],
      [
        "link symlinks each discovered dependency to its local source",
        "candidates are gathered from both package.json and package-lock.json (catches transitive deps)",
        "scoped dependencies are resolved to their git submodule path by matching the package name",
        "non-scoped dependencies passed via --packages are resolved from --mainPackagePath or --decafSourcePath",
        "@decaf-ts/* dependencies are resolved to the decaf source itself when --decafSourcePath is set",
        "--hub centers every linked dependency in one module so all dependents share a single instance",
        "installed packages without a lib/dist output (e.g. @nestjs/*) are linked whole so the hub's single physical copy is shared",
        "--onlyModules confines processing and link sources to the listed modules; unlisted sources keep their registry version",
        "dependencies whose source lives inside the consuming module are skipped (self-reference)",
        "unlink removes those links and reinstalls dependencies via npm run do-install",
        "any other operation is passed through to npm in each selected module",
      ],
      [
        "npm-link --operation link",
        "npm-link --operation unlink",
        "npm-link --packages @decaf-ts/* --mainPackagePath brain/node_modules/@decaf-ts --excludes @pdmfcsa/*",
        "npm-link --packages @decaf-ts/* --decafSourcePath ../decaf-ts",
        "npm-link --hub utils",
        "npm-link --onlyModules core,for-typeorm",
        "npm-link --operation install --include modules/core",
      ]
    );
  }

  /**
   * @protected
   * @async
   * @description Executes the selected npm-link operation across the workspace modules.
   * @summary Resolves the traversal depth, module selection, package source paths, hub,
   * operation, and excludes from the parsed answers; validates `--packages` and
   * `--decafSourcePath`; discovers git submodule modules and their package names; then walks
   * each selected module. For `link`, every candidate dependency is filtered by package-name
   * validity, exclude patterns, scope/`--packages` matching, and `--onlyModules` eligibility,
   * resolved to a source (hub-centered for non-hub modules, the decaf checkout for
   * `@decaf-ts/*` when configured, the matching submodule, or the source base path), and
   * symlinked, with every derived link/delete path confined to the module's `node_modules`.
   * The link target is normally the source's `lib` (or `dist` for `*styles`) directory; when
   * that output is absent but the source is an installed `node_modules` package (as
   * `@nestjs/*` packages always are), the whole package directory is linked into the module
   * so the hub keeps a single shared instance, creating the consumer's scoped `node_modules`
   * directory first when it does not exist. Local modules with a missing output are skipped
   * because they are not built yet, and self-referencing sources are skipped before the
   * output check.
   * `unlink` removes the dependency directories and runs `npm run do-install`; any other
   * operation is forwarded to npm.
   * @param {Object} answers - Parsed command answers, including logging settings and the
   * `maxTraversal`, `excludes`, `include`, `onlyModules`, `packages`, `mainPackagePath`,
   * `decafSourcePath`, `hub`, and `operation` options.
   * @return {Promise<void>} A promise that resolves after every selected module has been processed.
   * @mermaid
   * sequenceDiagram
   *   autonumber
   *   participant Run as NpmLinkCommand.run
   *   participant FS as fs
   *   Run->>Run: resolveSource(dependency, moduleName)
   *   Run->>FS: existsSync(sourceDir/innerCodePath)
   *   alt output present
   *     Run->>FS: symlink depRoot/innerCodePath -> output
   *   else output missing and installed package
   *     Note over Run: isInstalledPackageSource(sourceDir) is true
   *     Run->>FS: rmSync(depRoot)
   *     Run->>FS: symlink depRoot -> sourceDir (whole package)
   *   else output missing and local module
   *     Run-->>Run: skip dependency (not built yet)
   *   end
   */
  protected async run(
    answers: LoggingConfig &
      typeof DefaultCommandValues & {
        maxTraversal: unknown;
        excludes: unknown;
        include: unknown;
        onlyModules: unknown;
        packages: unknown;
        mainPackagePath: unknown;
        decafSourcePath: unknown;
        hub: unknown;
        operation: unknown;
      }
  ): Promise<void> {
    const maxTraversal = Number.parseInt(`${answers.maxTraversal || "2"}`, 10);
    const include = normalizeList(answers.include);
    const onlyModules = normalizeList(answers.onlyModules);
    const packages = normalizeList(answers.packages);
    const mainPackagePath = `${answers.mainPackagePath || ""}`.trim();
    const decafSourcePath = `${answers.decafSourcePath || ""}`.trim();
    const hub = `${answers.hub || ""}`.trim();
    const operation = `${answers.operation || "link"}`.trim() || "link";

    const excludesRaw = answers.excludes;
    const excludesProvided =
      excludesRaw !== undefined && excludesRaw !== null;
    const excludes = excludesProvided ? normalizeList(excludesRaw) : [];
    const effectiveExcludes = excludesProvided ? excludes : DEFAULT_EXCLUDES;

    const sourceBasePath = mainPackagePath
      ? path.resolve(mainPackagePath)
      : process.cwd();
    const decafSourceBase = decafSourcePath
      ? path.resolve(decafSourcePath)
      : "";

    if (packages.length > 0 && !mainPackagePath && !decafSourcePath) {
      console.log(
        "--mainPackagePath or --decafSourcePath is required when --packages is provided"
      );
      process.exit(1);
      return;
    }

    if (decafSourceBase && !fs.existsSync(decafSourceBase)) {
      console.log(`--decafSourcePath ${decafSourceBase} does not exist`);
      process.exit(1);
      return;
    }

    const outerPkg = readPackageJson(path.join(process.cwd(), "package.json"));
    if (!outerPkg || !outerPkg.name) {
      console.log("Could not determine the workspace package name");
      process.exit(1);
      return;
    }
    const scope = getScope(outerPkg.name);

    const modules = readGitModulesDeep(
      process.cwd(),
      Number.isFinite(maxTraversal) ? maxTraversal : 2
    );

    const moduleByName = new Map<string, string>();
    for (const moduleName of modules) {
      const moduleRoot = path.join(process.cwd(), moduleName);
      const mpkg = readPackageJson(path.join(moduleRoot, "package.json"));
      if (mpkg && mpkg.name) {
        moduleByName.set(mpkg.name, moduleName);
      }
    }

    const matchesAny = (value: string, patterns: string[]) =>
      patterns.some((pattern) => matchesPattern(value, pattern));

    let hubModule: string | undefined;
    if (hub) {
      hubModule =
        moduleByName.get(hub) ||
        modules.find(
          (moduleName) => moduleName === hub || path.basename(moduleName) === hub
        );
      if (!hubModule && fs.existsSync(path.join(process.cwd(), hub))) {
        hubModule = hub;
      }
      if (!hubModule) {
        console.log(`--hub module ${hub} was not found in the workspace`);
        process.exit(1);
        return;
      }
    }

    const selectedModules = modules.filter(
      (moduleName) =>
        (include.length === 0 || matchesAny(moduleName, include)) &&
        (onlyModules.length === 0 || matchesAny(moduleName, onlyModules))
    );

    if (hubModule && !selectedModules.includes(hubModule)) {
      selectedModules.unshift(hubModule);
    }

    const eligibleSourceModules = new Set(
      onlyModules.length > 0
        ? modules.filter((moduleName) => matchesAny(moduleName, onlyModules))
        : modules
    );

    // The hub is always processed, so its scoped dependencies must stay
    // linkable to their real sources even when --onlyModules omits them.
    // This exemption is scoped to the hub's own dependency set.
    if (hubModule) {
      const hubRoot = path.join(process.cwd(), hubModule);
      const hubPkg = readPackageJson(path.join(hubRoot, "package.json"));
      const hubCandidates = hubPkg
        ? Array.from(
            new Set([
              ...getDependencyList(hubPkg),
              ...readInstalledPackages(hubRoot),
            ])
          )
        : [];
      for (const dependency of hubCandidates) {
        const sourceModule = moduleByName.get(dependency);
        if (sourceModule) eligibleSourceModules.add(sourceModule);
      }
    }

    const shouldIgnoreDependency = (dependency: string) =>
      effectiveExcludes.some((pattern) => matchesPattern(dependency, pattern));
    const shouldLinkDependency = (dependency: string) =>
      dependency.startsWith(scope) ||
      packages.some((pattern) => matchesPattern(dependency, pattern));
    const isSourceEligible = (dependency: string): boolean => {
      if (!dependency.startsWith(scope)) return true;
      const sourceModule = moduleByName.get(dependency);
      if (!sourceModule) return true;
      return eligibleSourceModules.has(sourceModule);
    };

    const resolveSource = (
      dependency: string,
      moduleName: string
    ): string | undefined => {
      const packageName = getPackageName(dependency);
      if (hubModule && moduleName !== hubModule) {
        return path.join(process.cwd(), hubModule, "node_modules", dependency);
      }
      if (decafSourceBase && isDecafDependency(dependency)) {
        return path.join(decafSourceBase, packageName);
      }
      if (dependency.startsWith(scope)) {
        const modulePath = moduleByName.get(dependency);
        if (modulePath) {
          return path.join(process.cwd(), modulePath);
        }
        return path.join(sourceBasePath, packageName);
      }
      return path.join(sourceBasePath, packageName);
    };

    for (const moduleName of selectedModules) {
      const moduleRoot = path.join(process.cwd(), moduleName);
      const pkg = readPackageJson(path.join(moduleRoot, "package.json"));
      if (!pkg) continue;

      const candidates = Array.from(
        new Set([...getDependencyList(pkg), ...readInstalledPackages(moduleRoot)])
      );
      const dependencies = candidates.filter((dep) => {
        if (!isLinkableDependencyName(dep)) {
          console.log(
            `Skipping ${dep} in ${moduleName} - not a valid package name`
          );
          return false;
        }
        return shouldLinkDependency(dep) && isSourceEligible(dep);
      });

      if (operation === "link") {
        for (const dependency of dependencies) {
          if (shouldIgnoreDependency(dependency)) continue;

          const innerCodePath = dependency.endsWith("styles")
            ? "dist"
            : "lib";
          const sourceDir = resolveSource(dependency, moduleName);
          if (!sourceDir) {
            console.log(
              `Skipping ${dependency} - could not resolve source`
            );
            continue;
          }

          if (isWithin(moduleRoot, sourceDir)) {
            console.log(
              `Skipping ${dependency} in ${moduleName} - source is the module itself`
            );
            continue;
          }

          const sourcePath = path.join(sourceDir, innerCodePath);
          const sourceHasOutput = fs.existsSync(sourcePath);
          // Installed packages without a lib/dist build output (for example
          // every @nestjs/* package) are linked whole so the hub's single
          // physical instance is shared instead of being skipped. Only
          // installed packages get this fallback: a local module whose lib is
          // simply missing is not built yet and must still be skipped.
          const linkWholePackage =
            !sourceHasOutput && isInstalledPackageSource(sourceDir);
          if (!sourceHasOutput && !linkWholePackage) {
            console.log(
              `Skipping ${dependency} as ${sourcePath} does not exist in the local workspace`
            );
            continue;
          }

          const nodeModulesRoot = path.resolve(moduleRoot, "node_modules");
          const depRoot = path.resolve(nodeModulesRoot, dependency);
          // Defense in depth: never let a dependency name resolve outside the
          // module's own node_modules before any recursive delete or symlink.
          if (
            depRoot === nodeModulesRoot ||
            !isWithin(nodeModulesRoot, depRoot)
          ) {
            console.log(
              `Skipping ${dependency} in ${moduleName} - dependency path escapes node_modules`
            );
            continue;
          }

          try {
            // If the package root is itself a symlink (e.g. from a previous
            // whole-directory link), remove it so we restore the installed package
            try {
              if (fs.lstatSync(depRoot).isSymbolicLink()) {
                fs.rmSync(depRoot, { force: true, recursive: true });
              }
            } catch {
              // depRoot doesn't exist — that's fine
            }

            if (linkWholePackage) {
              console.log(
                `linking ${dependency} as a whole package (no ${innerCodePath} output) as a dependency of ${moduleName}`
              );
              fs.mkdirSync(path.dirname(depRoot), { recursive: true });
              fs.rmSync(depRoot, { force: true, recursive: true });
              fs.symlinkSync(
                path.relative(path.dirname(depRoot), sourceDir),
                depRoot,
                "dir"
              );
              continue;
            }

            console.log(`linking ${dependency} as a dependency of ${moduleName}`);
            const linkPath = path.join(depRoot, innerCodePath);
            fs.mkdirSync(depRoot, { recursive: true });
            fs.rmSync(linkPath, { force: true, recursive: true });
            fs.symlinkSync(
              path.relative(path.dirname(linkPath), sourcePath),
              linkPath,
              "dir"
            );
          } catch (error) {
            console.log(
              `Failed to link ${dependency} as a dependency of ${moduleName}: ${error}`
            );
            process.exit(1);
          }
        }
        continue;
      }

      if (operation === "unlink") {
        for (const dependency of dependencies) {
          if (shouldIgnoreDependency(dependency)) continue;

          const nodeModulesRoot = path.resolve(moduleRoot, "node_modules");
          const depRoot = path.resolve(nodeModulesRoot, dependency);
          if (
            depRoot === nodeModulesRoot ||
            !isWithin(nodeModulesRoot, depRoot)
          ) {
            console.log(
              `Skipping unlink of ${dependency} in ${moduleName} - dependency path escapes node_modules`
            );
            continue;
          }

          console.log(`unlinking ${dependency} as a dependency of ${moduleName}`);
          try {
            fs.rmSync(depRoot, {
              force: true,
              recursive: true,
            });
          } catch {
            process.exit(1);
          }
        }

        try {
          execSync("npm run do-install", {
            cwd: moduleRoot,
            env: process.env,
            stdio: "inherit",
          });
        } catch {
          process.exit(1);
        }
        continue;
      }

      console.log(`${operation}ing ${moduleName}`);
      try {
        execSync(`npm ${operation}`, {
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
