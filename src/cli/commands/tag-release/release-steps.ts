import { execSync } from "node:child_process";
import { Logger } from "@decaf-ts/logging";
import {
  hasSkipCiSuffix,
  PreferredSkipCiFlag,
  SemVersion,
  stripSkipCiSuffix,
} from "../../../utils/constants";
import { PublishContext, PublishStrategy } from "./types";

/**
 * @description Raw parsed arguments for the `tag-release` command.
 * @summary Option values keyed by flag name, plus optional positional arguments.
 * @typedef {Object} ReleaseArgs
 * @property {string[]} [positionals] - Positional arguments following the command.
 * @memberOf module:utils
 */
export type ReleaseArgs = Record<string, unknown> & {
  positionals?: string[];
};

/**
 * @description Tag and message values resolved from release arguments.
 * @summary Holds the explicit values that were supplied by flags or positionals, leaving
 * either undefined so callers can prompt or derive it.
 * @typedef {Object} ResolvedReleaseInputs
 * @property {string} [tagArg] - Explicit release tag, when supplied.
 * @property {string} [messageArg] - Explicit release message, when supplied.
 * @memberOf module:utils
 */
export type ResolvedReleaseInputs = {
  tagArg?: string;
  messageArg?: string;
};

/**
 * @description Resolves the tag and message from flags and positional arguments.
 * @summary Reads `--tag`/`--message` when present; when no tag flag was given, consumes
 * the first positional as the tag only if it validates, with remaining positionals joined
 * into the message. Otherwise all positionals are joined as the message.
 * @param {ReleaseArgs} args - Parsed release arguments.
 * @param {function(string): (string | undefined)} testVersion - Validator used to recognize a positional tag.
 * @returns {ResolvedReleaseInputs} The resolved tag and message values.
 * @function parseReleaseInputs
 * @example
 * const { tagArg, messageArg } = parseReleaseInputs({ positionals: ["patch", "fix", "login"] }, testVersion);
 * @memberOf module:utils
 */
export function parseReleaseInputs(
  args: ReleaseArgs,
  testVersion: (version: string) => string | undefined
): ResolvedReleaseInputs {
  let tagArg: string | undefined =
    typeof args.tag === "string" && args.tag.trim().length > 0
      ? (args.tag as string)
      : undefined;
  let messageArg: string | undefined =
    typeof args.message === "string" && args.message.trim().length > 0
      ? (args.message as string)
      : undefined;

  const positionals = (args.positionals || []) as string[];
  if (tagArg === undefined && positionals.length > 0) {
    if (testVersion(positionals[0])) {
      tagArg = positionals[0];
      if (messageArg === undefined && positionals.length > 1) {
        messageArg = positionals.slice(1).join(" ");
      }
    } else if (messageArg === undefined) {
      messageArg = positionals.join(" ");
    }
  }

  return { tagArg, messageArg };
}

/**
 * @description Normalizes a release message's skip-CI suffix.
 * @summary Appends the preferred skip-CI flag when `noCi` is set and none is present, and
 * otherwise normalizes any recognized skip-CI suffix to the preferred flag while leaving
 * the rest of the message untouched.
 * @param {string} message - Release message to normalize.
 * @param {boolean} [noCi=false] - Whether to force a skip-CI suffix.
 * @returns {string} The normalized release message.
 * @function normalizeReleaseMessage
 * @example
 * normalizeReleaseMessage("JIRA-1 fix login", true);
 * @memberOf module:utils
 */
export function normalizeReleaseMessage(message: string, noCi = false): string {
  let normalized = message;
  if (noCi && !hasSkipCiSuffix(normalized)) {
    normalized = `${normalized} ${PreferredSkipCiFlag}`;
  }
  if (hasSkipCiSuffix(normalized)) {
    normalized = `${stripSkipCiSuffix(normalized)} ${PreferredSkipCiFlag}`;
  }
  return normalized;
}

/**
 * @description Runs the repository's release preparation script.
 * @summary Executes `npm run prepare-release` in the current working directory with
 * inherited stdio so build, tests, and docs run before versioning.
 * @returns {void}
 * @function stagePreparedRelease
 * @example
 * stagePreparedRelease();
 * @memberOf module:utils
 */
export function stagePreparedRelease(): void {
  execSync("npm run prepare-release", {
    cwd: process.cwd(),
    stdio: "inherit",
  });
}

/**
 * @description Commits any changes produced by release preparation.
 * @summary Checks `git status --porcelain` and, when the tree is dirty, stages all changes
 * and creates a commit named after the tag and message.
 * @param {string} tag - Release tag used in the commit message.
 * @param {string} message - Release message used in the commit message.
 * @returns {void}
 * @function commitPreparedRelease
 * @example
 * commitPreparedRelease("1.2.0", "JIRA-1 fix login");
 * @memberOf module:utils
 */
export function commitPreparedRelease(tag: string, message: string): void {
  const status = execSync("git status --porcelain", {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  if (status.trim().length > 0) {
    execSync("git add .", { cwd: process.cwd(), stdio: "inherit" });
    execSync(
      `git commit -m "${tag} - ${message} - after release preparation"`,
      { cwd: process.cwd(), stdio: "inherit" }
    );
  }
}

/**
 * @description Bumps the package version and creates the release commit/tag.
 * @summary Runs `npm version <tag> -m <message>` from the current working directory.
 * @param {string} tag - Semver version or bump keyword accepted by `npm version`.
 * @param {string} message - Release message used for the version commit.
 * @returns {void}
 * @function bumpReleaseVersion
 * @example
 * bumpReleaseVersion("patch", "JIRA-1 fix login");
 * @memberOf module:utils
 */
export function bumpReleaseVersion(tag: string, message: string): void {
  execSync(`npm version "${tag}" -m "${message}"`, {
    cwd: process.cwd(),
    stdio: "inherit",
  });
}

/**
 * @description Pushes the release commit and tags to the origin remote.
 * @summary When the named git token secret is available, pushes via an authenticated HTTPS
 * URL embedding the git user and resolved token, then restores the upstream tracking branch.
 * Otherwise pushes with the ambient git credentials using `git push --follow-tags`.
 * @param {ReleaseArgs} args - Parsed release arguments (uses `git-user` when present).
 * @param {string} gitTokenName - Name of the secret holding the git push token.
 * @param {function(string): boolean} hasSecret - Predicate checking whether a named secret exists.
 * @param {function(string): string} resolveSecret - Resolver returning the named secret value.
 * @returns {void}
 * @function pushRelease
 * @example
 * pushRelease(args, "github", hasSecret, resolveSecret);
 * @memberOf module:utils
 */
export function pushRelease(
  args: ReleaseArgs,
  gitTokenName: string,
  hasSecret: (name: string) => boolean,
  resolveSecret: (name: string) => string
): void {
  if (hasSecret(gitTokenName)) {
    const currentBranch = execSync("git rev-parse --abbrev-ref HEAD", {
      cwd: process.cwd(),
      encoding: "utf8",
    }).trim();
    let upstream = "";
    try {
      upstream = execSync(
        "git rev-parse --abbrev-ref --symbolic-full-name '@{u}'",
        { cwd: process.cwd(), encoding: "utf8" }
      ).trim();
    } catch {
      upstream = "";
    }

    const gitUser =
      typeof args["git-user"] === "string" &&
      (args["git-user"] as string).trim().length > 0
        ? (args["git-user"] as string).trim()
        : execSync("git config user.name", {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim();

    const remoteUrl = execSync("git remote get-url origin", {
      cwd: process.cwd(),
      encoding: "utf8",
    }).trim();

    const token = resolveSecret(gitTokenName);
    execSync(
      `git push "https://${gitUser}:${token}@${remoteUrl.replace(/^https:\/\//, "")}" --follow-tags`,
      { cwd: process.cwd(), stdio: "inherit" }
    );

    if (upstream.length > 0) {
      try {
        execSync(
          `git branch --set-upstream-to="${upstream}" "${currentBranch}"`,
          { cwd: process.cwd(), stdio: "inherit" }
        );
      } catch {
        // ignore restore failures
      }
    }
  } else {
    execSync("git push --follow-tags", {
      cwd: process.cwd(),
      stdio: "inherit",
    });
  }
}

/**
 * @description Publishes the release locally when the release message requests skip-CI.
 * @summary When the message carries a skip-CI suffix, resolves the publish strategy and
 * publishes using dry-run mode, ambient interactive auth (`NPM_PUBLISH_INTERACTIVE` not
 * `"0"`), or injected npm/JSR tokens when available; otherwise logs that CI will publish.
 * @param {Object} options - Publication settings and dependency callbacks.
 * @param {string} options.message - Final release message.
 * @param {string} options.tag - Resolved release tag.
 * @param {"public" | "restricted"} options.publishAccessValue - npm access level for publishing.
 * @param {boolean} options.dryRun - Whether to rehearse publishing without contacting registries.
 * @param {string} options.npmTokenName - Secret name for the npm token.
 * @param {string} options.jsrTokenName - Secret name for the JSR token.
 * @param {function(): PublishStrategy} options.resolveStrategy - Resolves the repository publish strategy.
 * @param {function(string): boolean} options.hasSecret - Predicate checking whether a named secret exists.
 * @param {function(string): string} options.resolveSecret - Resolver returning the named secret value.
 * @param {Logger} options.log - Logger used for publish diagnostics.
 * @returns {void}
 * @function publishRelease
 * @example
 * publishRelease({ message, tag, publishAccessValue: "public", dryRun: false, npmTokenName: "npm", jsrTokenName: "jsr", resolveStrategy, hasSecret, resolveSecret, log });
 * @memberOf module:utils
 */
export function publishRelease(options: {
  message: string;
  tag: string;
  publishAccessValue: "public" | "restricted";
  dryRun: boolean;
  npmTokenName: string;
  jsrTokenName: string;
  resolveStrategy: () => PublishStrategy;
  hasSecret: (name: string) => boolean;
  resolveSecret: (name: string) => string;
  log: Logger;
}): void {
  const {
    message,
    tag,
    publishAccessValue,
    dryRun,
    npmTokenName,
    jsrTokenName,
    resolveStrategy,
    hasSecret,
    resolveSecret,
  } = options;
  const log = options.log;
  const interactivePublish = process.env.NPM_PUBLISH_INTERACTIVE !== "0";

  if (hasSkipCiSuffix(message)) {
    const strategy = resolveStrategy();
    const context: PublishContext = {
      npmToken: "",
      accessValue: publishAccessValue,
      isPrerelease: tag === SemVersion.PRERELEASE,
      cwd: process.cwd(),
      interactivePublish,
      dryRun,
    };

    if (dryRun) {
      // A dry-run never contacts a registry, so no token is required.
      strategy.publish({ ...context, interactivePublish: true });
    } else if (interactivePublish) {
      strategy.publish({ ...context, interactivePublish: true });
    } else if (hasSecret(npmTokenName)) {
      context.npmToken = resolveSecret(npmTokenName);
      context.interactivePublish = false;
      if (hasSecret(jsrTokenName)) context.jsrToken = resolveSecret(jsrTokenName);
      strategy.publish(context);
    } else {
      log.warn(
        `Release message ends with a skip-CI flag, so CI will skip publishing too, but no npm token was found (checked secret '${npmTokenName}') — this release will not be published anywhere. Publish it manually or configure the token.`
      );
    }
  } else {
    log.info("Skipping local publish; CI will publish this release.");
  }
}
