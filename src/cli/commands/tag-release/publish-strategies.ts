import { execSync } from "node:child_process";
import {
  PublishContext,
  PublishStrategy,
  PublishTarget,
  TagReleaseConfig,
} from "./types";
import {
  defaultPublishTargets,
  resolvePublishTargets,
} from "./publish-targets";

/**
 * @description Default publish strategy: `npm publish` from the repository root.
 * @summary Lets the local (skip-CI) publish run either with an injected
 * `NPM_TOKEN` (non-interactive, token passed via the command environment) or,
 * when `ctx.interactivePublish` is set, without any token so npm's ambient
 * authentication (keychain/`.npmrc`) is used.
 * @class RootPublishStrategy
 * @implements {PublishStrategy}
 * @param {PublishTarget[]} [targets=defaultPublishTargets(".")] - Ordered publish targets to run from the repo root.
 * @memberOf module:utils
 */
export class RootPublishStrategy implements PublishStrategy {
  constructor(
    private readonly targets: PublishTarget[] = defaultPublishTargets(".")
  ) {}

  /**
   * @description Publishes every configured target from the repository root.
   * @summary Runs each target's publish command in order so the npm/pnpm/jsr registries are
   * contacted in the configured sequence.
   * @param {PublishContext} ctx - Publish execution context.
   * @returns {void}
   * @example
   * new RootPublishStrategy().publish(context);
   */
  publish(ctx: PublishContext): void {
    for (const target of this.targets) target.publish(ctx);
  }
}

/**
 * @description Publishes a subdirectory's own package.json, optionally building it first.
 * @summary For repos whose publishable output lives in a subdirectory with its own
 * package.json -- e.g. `dist/lib` from ng-packagr -- rather than the repo root.
 * Like {@link RootPublishStrategy}, it injects `NPM_TOKEN` unless
 * `ctx.interactivePublish` is set, in which case npm's ambient authentication
 * is used.
 * @class SubdirectoryPublishStrategy
 * @implements {PublishStrategy}
 * @param {string} dir - Directory (relative to the repo root) to publish
 * @param {string} [prePublishScript] - npm script to run before publishing
 * @param {PublishTarget[]} [targets] - Explicit publish targets; defaults to `defaultPublishTargets(dir)`.
 * @memberOf module:utils
 */
export class SubdirectoryPublishStrategy implements PublishStrategy {
  constructor(
    private readonly dir: string,
    private readonly prePublishScript?: string,
    private readonly targets?: PublishTarget[]
  ) {}

  /**
   * @description Builds and publishes the configured subdirectory.
   * @summary Runs the optional `prePublishScript` in the repository root via `npm run`,
   * then publishes the `dir` subdirectory through each configured target.
   * @param {PublishContext} ctx - Publish execution context.
   * @returns {void}
   * @example
   * new SubdirectoryPublishStrategy("dist/lib").publish(context);
   */
  publish(ctx: PublishContext): void {
    if (this.prePublishScript) {
      execSync(`npm run ${this.prePublishScript}`, {
        cwd: ctx.cwd,
        stdio: "inherit",
      });
    }
    const targets = this.targets ?? defaultPublishTargets(this.dir);
    for (const target of targets) target.publish(ctx);
  }
}

/**
 * @description Registry of named publish strategies, resolved from {@link TagReleaseConfig}.
 * @summary Add an entry here for each new {@link PublishStrategy} implementation, so a
 * repo can opt in via `"tagRelease": { "strategy": "<name>" }` in its own package.json
 * -- scaling to new release-process exceptions never requires touching this class.
 * @const PUBLISH_STRATEGIES
 * @memberOf module:utils
 */
export const PUBLISH_STRATEGIES: Record<
  string,
  (config: TagReleaseConfig) => PublishStrategy
> = {
  root: (config) => new RootPublishStrategy(resolvePublishTargets(config, ".")),
  subdirectory: (config) =>
    new SubdirectoryPublishStrategy(
      config.publishDir || ".",
      config.prePublishScript,
      resolvePublishTargets(config, config.publishDir || ".")
    ),
};
