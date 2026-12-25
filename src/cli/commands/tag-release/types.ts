/**
 * @description Execution context passed to publish strategies and targets.
 * @summary Carries the resolved tokens, access level, prerelease flag, working directory,
 * interactive-publish mode, and optional dry-run/JSR settings used to build publish commands.
 * @typedef {Object} PublishContext
 * @property {string} npmToken - npm token injected through the child environment when not in interactive mode.
 * @property {"public" | "restricted"} accessValue - npm access level passed as `--access`.
 * @property {boolean} isPrerelease - Whether the release is a prerelease (publishes under the `prerelease` dist-tag).
 * @property {string} cwd - Repository root working directory.
 * @property {boolean} interactivePublish - When `true`, uses ambient npm authentication instead of injecting a token.
 * @property {boolean} [dryRun] - When `true`, every target appends its dry-run flag without contacting a registry.
 * @property {string} [jsrToken] - Optional JSR token injected as `JSR_TOKEN`; absent is valid for OIDC/ambient auth.
 * @memberOf module:utils
 */
export interface PublishContext {
  npmToken: string;
  accessValue: "public" | "restricted";
  isPrerelease: boolean;
  cwd: string;
  interactivePublish: boolean;
  // When set, every target appends its own dry-run flag (npm/pnpm `--dry-run`,
  // JSR `npx jsr publish --dry-run`) so a release can be rehearsed end-to-end
  // without contacting a registry.
  dryRun?: boolean;
  // Optional JSR token, injected as JSR_TOKEN only when present; JSR publish also
  // supports OIDC/ambient auth, so an absent token is not an error.
  jsrToken?: string;
}

/**
 * @description Strategy for the local (skip-CI) npm publish step.
 * @summary Lets a repo's release process diverge from a plain `npm publish` from the
 * repo root -- e.g. an Angular library published from its ng-packagr build output --
 * without special-casing that repo in this shared class. Add a new implementation for
 * each new kind of exception and register it in {@link PUBLISH_STRATEGIES}; a repo
 * opts in via its own package.json, not by editing this file.
 * @interface PublishStrategy
 * @memberOf module:utils
 */
export interface PublishStrategy {
  publish(ctx: PublishContext): void;
}

// A single registry publishing target (npm, pnpm, JSR/deno). One target runs
// exactly one publish command; a PublishStrategy owns the location (repo root vs a
// build subdirectory) and runs an ordered list of these targets.
/**
 * @description A single registry publishing target.
 * @summary Represents one publish command (npm, pnpm, or JSR) run by a
 * {@link PublishStrategy}; the strategy owns the location while each target performs the
 * actual publish invocation.
 * @interface PublishTarget
 * @property {string} name - Target name (for example `npm`, `pnpm`, or `jsr`).
 * @memberOf module:utils
 */
export interface PublishTarget {
  /** Target name (for example `npm`, `pnpm`, or `jsr`). */
  readonly name: string;
  /**
   * @description Publishes the package through this target.
   * @summary Executes the target's publish command using the supplied context.
   * @param {PublishContext} ctx - Publish execution context.
   * @returns {void}
   */
  publish(ctx: PublishContext): void;
}

// Per-package JSR (deno) publish configuration. JSR publishes from the
// directory holding `jsr.json`/`deno.json`; when `dir` is omitted the location
// strategy's own directory is used. `enabled` forces JSR on/off regardless of
// config-file discovery.
/**
 * @description Per-package JSR (deno) publish configuration.
 * @summary Configures JSR publishing location and enablement. JSR publishes from the
 * directory holding `jsr.json`/`deno.json`; when `dir` is omitted the location strategy's
 * own directory is used. `enabled` forces JSR on or off regardless of config-file discovery.
 * @typedef {Object} JsrPublishConfig
 * @property {boolean} [enabled] - Force JSR publishing on (`true`) or off (`false`).
 * @property {string} [dir] - Directory to publish from; defaults to the strategy directory.
 * @property {string} [configFile] - Explicit JSR config file path to use.
 * @property {boolean} [dryRun] - Append `--dry-run` for this target's publish command.
 * @memberOf module:utils
 */
export interface JsrPublishConfig {
  enabled?: boolean;
  dir?: string;
  configFile?: string;
  dryRun?: boolean;
}

/**
 * @description Per-repository release overrides, read from package.json's `tagRelease` key.
 * @summary `strategy` selects a {@link PublishStrategy} by name from
 * {@link PUBLISH_STRATEGIES}; when omitted, "subdirectory" is inferred if `publishDir`
 * or `prePublishScript` is set, else "root". Add fields here as new strategies need
 * their own config, e.g.:
 * `{ "tagRelease": { "strategy": "subdirectory", "publishDir": "dist/lib", "prePublishScript": "build:prod" } }`.
 * @typedef {Object} TagReleaseConfig
 * @property {string} [strategy] - Publish strategy name (a key in {@link PUBLISH_STRATEGIES})
 * @property {string} [publishDir] - Directory to publish (subdirectory strategy)
 * @property {string} [prePublishScript] - npm script to run before publishing (subdirectory strategy)
 * @memberOf module:utils
 */
export interface TagReleaseConfig {
  strategy?: string;
  publishDir?: string;
  prePublishScript?: string;
  targets?: string[];
  dryRun?: boolean;
  jsr?: JsrPublishConfig;
}
