import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { JsrPublishConfig, PublishContext, PublishTarget, TagReleaseConfig } from "./types";

/**
 * @description Default ordered publish targets.
 * @summary The registry clients used when `tagRelease.targets` is absent: npm, pnpm (same
 * npm registry), and JSR.
 * @const DEFAULT_PUBLISH_TARGETS
 * @memberOf module:utils
 */
export const DEFAULT_PUBLISH_TARGETS: string[] = ["npm", "pnpm", "jsr"];

/**
 * @description Config file names JSR resolves, in precedence order.
 * @summary Candidate JSR configuration files probed by {@link resolveJsrConfigFile}:
 * `jsr.json`, `jsr.jsonc`, `deno.json`, and `deno.jsonc`.
 * @const JSR_CONFIG_FILES
 * @memberOf module:utils
 */
export const JSR_CONFIG_FILES: string[] = [
  "jsr.json",
  "jsr.jsonc",
  "deno.json",
  "deno.jsonc",
];

/**
 * @description Normalizes a publish directory for npm-style publish commands.
 * @summary Prefixes bare relative directories (for example `dist/lib`) with `./` so npm
 * does not parse them as a `<github-user>/<repo>` package spec. Absolute and already-dotted
 * paths are returned unchanged.
 * @param {string} dir - Publish directory path.
 * @returns {string} The normalized publish directory argument.
 * @function normalizePublishDir
 * @example
 * normalizePublishDir("dist/lib"); // "./dist/lib"
 * @memberOf module:utils
 */
export function normalizePublishDir(dir: string): string {
  return dir.startsWith(".") || dir.startsWith("/") ? dir : `./${dir}`;
}

// Rejects any value that could break out of the double-quoted shell argument it is
// interpolated into. This is the CWE-78 guard for the publish commands.
function assertShellSafe(value: string, label: string): string {
  if (/[\0\n\r"`$\\]/.test(value)) {
    throw new Error(
      `${label} contains characters that are unsafe to interpolate into a shell command: ${JSON.stringify(value)}`
    );
  }
  return value;
}

function accessFlag(ctx: PublishContext): string {
  if (ctx.accessValue !== "public" && ctx.accessValue !== "restricted") {
    throw new Error(
      `Invalid publish access value: ${JSON.stringify(ctx.accessValue)}`
    );
  }
  return `--access "${ctx.accessValue}"`;
}

function publishDirArg(dir: string): string {
  if (!dir || dir === ".") return "";
  return ` "${assertShellSafe(normalizePublishDir(dir), "publish directory")}"`;
}

// npm/pnpm take the token through the child environment, never through the shell
// command string, so a token value can never be interpreted by the shell.
function npmPublishEnv(ctx: PublishContext): NodeJS.ProcessEnv {
  return ctx.interactivePublish || !ctx.npmToken
    ? { ...process.env }
    : { ...process.env, NPM_TOKEN: assertShellSafe(ctx.npmToken, "npm token") };
}

function jsrPublishEnv(ctx: PublishContext): NodeJS.ProcessEnv {
  return ctx.jsrToken
    ? { ...process.env, JSR_TOKEN: assertShellSafe(ctx.jsrToken, "JSR token") }
    : { ...process.env };
}

function dryRunFlag(ctx: PublishContext, targetDryRun?: boolean): string {
  return ctx.dryRun || targetDryRun ? " --dry-run" : "";
}

/**
 * @description npm registry publish target.
 * @summary Runs `npm publish` from the configured directory, injecting `NPM_TOKEN` through
 * the child environment unless `ctx.interactivePublish` is set (ambient/auth via keychain
 * or `.npmrc`), applying the access level and prerelease tag, and appending `--dry-run`
 * when requested.
 * @class NpmPublishTarget
 * @implements {PublishTarget}
 * @param {string} [dir="."] - Directory to publish from, relative to the repo root.
 * @memberOf module:utils
 */
export class NpmPublishTarget implements PublishTarget {
  /** @description Target name (`npm`). */
  readonly name = "npm";

  constructor(private readonly dir: string = ".") {}

  /**
   * @description Publishes the package with `npm publish`.
   * @summary Executes npm publish in the configured directory using the context's access
   * level, prerelease tag, dry-run flag, and authentication mode.
   * @param {PublishContext} ctx - Publish execution context.
   * @returns {void}
   * @example
   * new NpmPublishTarget("dist/lib").publish(context);
   */
  publish(ctx: PublishContext): void {
    const tagFlag = ctx.isPrerelease ? " --tag prerelease" : "";
    const command = `npm publish${publishDirArg(this.dir)} --ignore-scripts ${accessFlag(ctx)}${tagFlag}${dryRunFlag(ctx)}`;
    execSync(command, {
      cwd: ctx.cwd,
      stdio: "inherit",
      env: npmPublishEnv(ctx),
    });
  }
}

/**
 * @description pnpm registry publish target.
 * @summary Runs `pnpm publish` against the same npm registry using the npm auth path.
 * Skips publishing when the immutable `name@version` already exists on the registry
 * (unless dry-running), and disables pnpm's git checks with `--no-git-checks` because the
 * release script owns git state.
 * @class PnpmPublishTarget
 * @implements {PublishTarget}
 * @param {string} [dir="."] - Directory to publish from, relative to the repo root.
 * @memberOf module:utils
 */
export class PnpmPublishTarget implements PublishTarget {
  /** @description Target name (`pnpm`). */
  readonly name = "pnpm";

  constructor(private readonly dir: string = ".") {}

  /**
   * @description Publishes the package with `pnpm publish` when the version is not yet published.
   * @summary Checks the npm registry for the package version first and returns early when it
   * already exists; otherwise runs pnpm publish with the context's access level, tag,
   * dry-run flag, and authentication mode.
   * @param {PublishContext} ctx - Publish execution context.
   * @returns {void}
   * @example
   * new PnpmPublishTarget(".").publish(context);
   */
  publish(ctx: PublishContext): void {
    // npm and pnpm publish to the same registry. A package version can only be
    // created once, so pnpm is a fallback client when that version is not there.
    const packageDir =
      this.dir === "."
        ? ctx.cwd
        : isAbsolute(this.dir)
          ? this.dir
          : join(ctx.cwd, this.dir);
    let pkg: { name?: unknown; version?: unknown };
    try {
      pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
    } catch {
      pkg = {};
    }
    if (
      !ctx.dryRun &&
      typeof pkg.name === "string" &&
      typeof pkg.version === "string" &&
      npmRegistryHasVersion(pkg.name, pkg.version, ctx)
    ) {
      return;
    }

    const tagFlag = ctx.isPrerelease ? " --tag prerelease" : "";
    const command = `pnpm publish${publishDirArg(this.dir)} --no-git-checks ${accessFlag(ctx)}${tagFlag}${dryRunFlag(ctx)}`;
    execSync(command, {
      cwd: ctx.cwd,
      stdio: "inherit",
      env: npmPublishEnv(ctx),
    });
  }
}

/**
 * @description JSR (deno) publish target.
 * @summary Runs `npx --yes jsr publish --allow-dirty` without requiring a global deno
 * installation. Discovers the package's JSR config (or honors `config.enabled`), syncs the
 * config version from `package.json`, and is skipped when no JSR config is discoverable
 * unless explicitly enabled. `ctx.dryRun` or `config.dryRun` appends `--dry-run`.
 * @class JsrPublishTarget
 * @implements {PublishTarget}
 * @param {string} [dir="."] - Default directory to publish from.
 * @param {JsrPublishConfig} [config={}] - JSR-specific enablement, directory, config file, and dry-run settings.
 * @memberOf module:utils
 */
export class JsrPublishTarget implements PublishTarget {
  /** @description Target name (`jsr`). */
  readonly name = "jsr";

  constructor(
    private readonly dir: string = ".",
    private readonly config: JsrPublishConfig = {}
  ) {}

  /**
   * @description Publishes the package with `npx jsr publish`.
   * @summary Resolves the effective directory and JSR config file, syncs the config version
   * with `package.json`, then executes the JSR publish command unless disabled or unconfigured.
   * @param {PublishContext} ctx - Publish execution context.
   * @returns {void}
   * @example
   * new JsrPublishTarget(".").publish(context);
   */
  publish(ctx: PublishContext): void {
    if (this.config.enabled === false) return;
    const dir = this.config.dir || this.dir;
    const cwd =
      dir === "." ? ctx.cwd : isAbsolute(dir) ? dir : join(ctx.cwd, dir);
    const configFile = resolveJsrConfigFile(cwd, this.config.configFile);
    if (!configFile && this.config.enabled !== true) {
      return;
    }
    if (configFile) {
      const packageJson = JSON.parse(
        readFileSync(join(ctx.cwd, "package.json"), "utf8")
      );
      if (typeof packageJson.version === "string") {
        syncJsrVersion(configFile, packageJson.version);
      }
    }
    const command = `npx --yes jsr publish --allow-dirty${dryRunFlag(ctx, this.config.dryRun)}`;
    execSync(command, {
      cwd,
      stdio: "inherit",
      env: jsrPublishEnv(ctx),
    });
  }
}

// Returns true when npm already has this immutable version. npm and pnpm use the
// same registry, so publishing it again through pnpm would fail as a duplicate.
function npmRegistryHasVersion(
  name: string,
  version: string,
  ctx: PublishContext
): boolean {
  try {
    execSync(
      `npm view "${assertShellSafe(`${name}@${version}`, "package reference")}" version`,
      {
        cwd: ctx.cwd,
        stdio: "ignore",
        env: npmPublishEnv(ctx),
      }
    );
    return true;
  } catch {
    return false;
  }
}

// Strip JSONC comments and trailing commas outside strings so JSR config files
// can be updated without accidentally changing comment-like text inside values.
function stripJsoncSyntax(source: string): string {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      output += "\n";
      continue;
    }
    if (char === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") output += "\n";
        i++;
      }
      i++;
      continue;
    }
    if (char === ",") {
      let next = i + 1;
      while (/\s/.test(source[next] || "")) next++;
      if (source[next] === "}" || source[next] === "]") continue;
    }
    output += char;
  }
  return output;
}

function syncJsrVersion(configFile: string, version: string): void {
  const config = JSON.parse(stripJsoncSyntax(readFileSync(configFile, "utf8")));
  config.version = version;
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);
}

/**
 * @description Resolves the JSR config file for a package directory.
 * @summary Mirrors JSR's own discovery order (`jsr.json`, `jsr.jsonc`, `deno.json`,
 * `deno.jsonc`), then falls back to a `package.json` carrying a `jsr` field, a
 * `publishConfig.jsr` field, or a `publishConfig.registry` mentioning `jsr`. An explicit
 * `configFile` path takes precedence when it exists.
 * @param {string} dir - Package directory to inspect.
 * @param {string} [configFile] - Optional explicit config file path (relative to `dir` or absolute).
 * @returns {string | undefined} The resolved config file path, or `undefined` when not JSR configured.
 * @function resolveJsrConfigFile
 * @example
 * const configFile = resolveJsrConfigFile("dist/lib");
 * @memberOf module:utils
 */
export function resolveJsrConfigFile(
  dir: string,
  configFile?: string
): string | undefined {
  if (configFile) {
    const explicit = isAbsolute(configFile) ? configFile : join(dir, configFile);
    return existsSync(explicit) ? explicit : undefined;
  }
  for (const name of JSR_CONFIG_FILES) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (pkg && typeof pkg === "object") {
      if (pkg.jsr) return join(dir, "package.json");
      const publishConfig = pkg.publishConfig;
      if (publishConfig && typeof publishConfig === "object") {
        if (publishConfig.jsr) return join(dir, "package.json");
        if (
          typeof publishConfig.registry === "string" &&
          publishConfig.registry.includes("jsr")
        ) {
          return join(dir, "package.json");
        }
      }
    }
  } catch {
    // no package.json / unparseable -> not JSR configured
  }
  return undefined;
}

/**
 * @description Registry of publish target factories keyed by target name.
 * @summary Maps `npm`, `pnpm`, `jsr`, and the `deno` alias (for `jsr`) to factories that
 * construct a {@link PublishTarget} for a repository config and publish directory.
 * @type {Record<string, function(TagReleaseConfig, string): PublishTarget>}
 * @memberOf module:utils
 */
export const PUBLISH_TARGETS: Record<
  string,
  (config: TagReleaseConfig, dir: string) => PublishTarget
> = {
  npm: (_config, dir) => new NpmPublishTarget(dir),
  pnpm: (_config, dir) => new PnpmPublishTarget(dir),
  jsr: (config, dir) => new JsrPublishTarget(dir, config.jsr),
  deno: (config, dir) => new JsrPublishTarget(dir, config.jsr),
};

/**
 * @description Resolves the ordered publish targets from a repository config.
 * @summary Uses `config.targets` when non-empty, otherwise {@link DEFAULT_PUBLISH_TARGETS};
 * unknown target names are ignored and the configured order is preserved so npm publishes first.
 * @param {TagReleaseConfig} [config={}] - Per-repository release overrides.
 * @param {string} [dir="."] - Publish directory passed to each target factory.
 * @returns {PublishTarget[]} The ordered publish targets.
 * @function resolvePublishTargets
 * @example
 * const targets = resolvePublishTargets({ targets: ["npm"] }, ".");
 * @memberOf module:utils
 */
export function resolvePublishTargets(
  config: TagReleaseConfig = {},
  dir: string = "."
): PublishTarget[] {
  const names =
    Array.isArray(config.targets) && config.targets.length > 0
      ? config.targets
      : DEFAULT_PUBLISH_TARGETS;
  const targets: PublishTarget[] = [];
  for (const name of names) {
    const factory = PUBLISH_TARGETS[name];
    if (factory) targets.push(factory(config, dir));
  }
  return targets;
}

/**
 * @description Creates the default publish targets for a location strategy.
 * @summary Returns npm, pnpm, and JSR targets all configured to publish from `dir`.
 * @param {string} dir - Publish directory relative to the repo root.
 * @returns {PublishTarget[]} The default ordered publish targets.
 * @function defaultPublishTargets
 * @example
 * const targets = defaultPublishTargets("dist/lib");
 * @memberOf module:utils
 */
export function defaultPublishTargets(dir: string): PublishTarget[] {
  return [
    new NpmPublishTarget(dir),
    new PnpmPublishTarget(dir),
    new JsrPublishTarget(dir),
  ];
}
