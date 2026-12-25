/* istanbul ignore file */
import { readFileSync } from "node:fs";
import { LoggingConfig } from "@decaf-ts/logging";
import { Command } from "../command";
import { DefaultCommandValues } from "../index";
import { printCommandHelp } from "./help.command";
import { resolveSecret, hasSecret } from "./credentials.command";
import { options } from "./tag-release/options";
import {
  PublishStrategy,
  TagReleaseConfig,
} from "./tag-release/types";
import {
  PUBLISH_STRATEGIES,
  RootPublishStrategy,
} from "./tag-release/publish-strategies";
import {
  deriveBumpType,
  ensureReleaseBranch,
  prepareMessage,
  prepareVersion,
  testVersion,
} from "./tag-release/versioning";
import {
  bumpReleaseVersion,
  commitPreparedRelease,
  normalizeReleaseMessage,
  parseReleaseInputs,
  publishRelease,
  pushRelease,
  stagePreparedRelease,
} from "./tag-release/release-steps";
export * from "./tag-release/types";
export * from "./tag-release/publish-targets";
export * from "./tag-release/publish-strategies";

/**
 * @class ReleaseScript
 * @extends {Command}
 * @category scripts
 * @description TypeScript-native alternative to bin/tag-release.sh.
 * @summary Automates the release process: derives (or accepts) the semver bump from
 * the release message, updates the version, tags, pushes, and optionally publishes to
 * npm. Mirrors bin/tag-release.sh's flags and message-suffix conventions so both stay
 * interchangeable across decaf-ts repositories. The release message is never stripped
 * of its suffix flags before being committed/tagged, so CI can act on the same
 * -bug/-fix/-breaking/-prerelease convention. Skip-CI detection accepts this project's
 * own -no-ci flag as well as any of GitHub's natively-recognized skip keywords
 * ([skip ci], [ci skip], [no ci], [skip actions], [actions skip]); when this script
 * itself needs to mark a message as skip-CI it appends [skip ci], since that one is
 * also honored natively by GitHub for push/pull_request-triggered workflows.
 * Repo-specific publish quirks (e.g. an Angular library that must be published from
 * its ng-packagr build output rather than the repo root) are handled by a
 * {@link PublishStrategy}, selected via package.json's `tagRelease` key -- see
 * {@link TagReleaseConfig} and {@link PUBLISH_STRATEGIES} -- rather than special-cased
 * here, so each repo's own exceptions live with that repo, and a new kind of exception
 * is a new strategy implementation rather than a change to this class.
 *
 * @param {Object} options - Configuration options for the script
 * @param {string} options.message - The release message (short: 'm')
 * @param {string} options.tag - The version tag to use (short: 't'); derived from the message when omitted
 * @param {boolean} options.public - Publish to the public npm registry (default)
 * @param {boolean} options.private - Publish to the restricted npm registry
 * @param {boolean} options.no-ci - Append [skip ci] to the message (if no skip-CI flag is already present) and publish locally instead of waiting for CI
 * @param {string} options.git-token - Secret name for the git push token (default: 'github')
 * @param {string} options.npm-token - Secret name for the npm publish token (default: 'npm')
 * @param {string} options.git-user - Git user name embedded in authenticated pushes
 *
 * Positional arguments are also accepted, mirroring bin/tag-release.sh: the first
 * positional is the tag, everything after it is joined (unquoted) into the message —
 * `tag-release patch fix a critical login bug` needs no quoting. Positionals only fill
 * in whichever of --tag/--message was not passed as a flag.
 *
 * Local (skip-CI) publish authentication is controlled by `NPM_PUBLISH_INTERACTIVE`:
 * when it is not exactly "0", the publish runs without injecting `NPM_TOKEN` so the
 * ambient npm authentication (credentials resolver / keychain / `.npmrc`) is used;
 * when it is exactly "0", the resolved npm secret is injected as before.
 */
export class ReleaseScript extends Command<typeof options, void> {
  constructor() {
    super("ReleaseScript", options);
  }

  /**
   * @description Reads this repo's tag-release config.
   * @summary Missing file/key/parse errors all resolve to "no overrides" -- config is
   * optional, absence just means the default {@link RootPublishStrategy}.
   * @returns {TagReleaseConfig} The repo's tagRelease config, or an empty object
   */
  private readTagReleaseConfig(): TagReleaseConfig {
    try {
      const pkg = JSON.parse(readFileSync("package.json", "utf8"));
      return (pkg.tagRelease as TagReleaseConfig) || {};
    } catch {
      return {};
    }
  }

  /**
   * @description Resolves this repo's {@link PublishStrategy} from its tagRelease config.
   * @summary An explicit `strategy` name wins; otherwise "subdirectory" is inferred
   * when `publishDir`/`prePublishScript` is set, else "root". An unrecognized strategy
   * name logs a warning and falls back to {@link RootPublishStrategy} rather than
   * failing the release outright.
   * @returns {PublishStrategy}
   */
  private resolvePublishStrategy(): PublishStrategy {
    const config = this.readTagReleaseConfig();
    const name =
      config.strategy ||
      (config.publishDir || config.prePublishScript ? "subdirectory" : "root");
    const factory = PUBLISH_STRATEGIES[name];
    if (!factory) {
      this.log
        .for(this.resolvePublishStrategy)
        .warn(
          `Unknown tagRelease.strategy '${name}'; falling back to the root strategy.`
        );
      return new RootPublishStrategy();
    }
    return factory(config);
  }

  /**
   * @description Guards that the release runs from the main branch.
   * @summary Delegates to {@link ensureReleaseBranch} so releases are restricted to
   * `master`/`main` unless explicitly allowed.
   * @param {boolean} [allowFromBranch=false] - Skip the branch guard when `true`.
   * @returns {void}
   * @throws {Error} When run from a branch other than `master` or `main` and not allowed.
   */
  private ensureReleaseBranch(allowFromBranch = false): void {
    ensureReleaseBranch(allowFromBranch);
  }

  /**
   * @description Derives the semver bump type from a release message's suffix.
   * @summary -breaking bumps major, -bug/-fix bump patch, -prerelease triggers a
   * prerelease bump, and no matching suffix defaults to minor. Any trailing skip-CI
   * flag (this project's -no-ci, or one of GitHub's native [skip ci]-style keywords)
   * is stripped only for this check; the message itself is returned untouched by the
   * caller so every flag stays in the committed/tagged text.
   * @param {string} message - The release message
   * @returns {string} One of the {@link SemVersion} values
   */
  deriveBumpType(message: string): string {
    return deriveBumpType(message);
  }

  /**
   * @description Prepares the version for the release.
   * @summary Validates the provided tag, or falls back to the derived bump type
   * (confirmed interactively) if none was given.
   * @param {string} [tag] - The version tag to prepare
   * @param {string} suggested - The bump type derived from the release message
   * @returns {Promise<string>} The prepared version tag
   */
  async prepareVersion(
    tag: string | undefined,
    suggested: string
  ): Promise<string> {
    return prepareVersion(this.log, tag, suggested);
  }

  /**
   * @description Tests if the provided version is valid.
   * @summary This method checks if the version is a valid semantic version or a predefined update type (PATCH, MINOR, MAJOR, PRERELEASE).
   * @param {string} version - The version to test
   * @returns {string | undefined} The validated version or undefined if invalid
   */
  testVersion(version: string): string | undefined {
    return testVersion(this.log, version);
  }

  /**
   * @description Prepares the release message.
   * @summary This method either returns the provided message or prompts the user for a new one if not provided.
   * @param {string} [message] - The release message
   * @returns {Promise<string>} The prepared release message
   */
  async prepareMessage(message?: string): Promise<string> {
    return prepareMessage(this.log, message);
  }

  protected override help(): void {
    printCommandHelp(
      this.log,
      "tag-release",
      "Prepare, tag, and publish a release from the current repository (TypeScript-native alternative to bin/tag-release.sh).",
      "tag-release [options] [tag] [message...]",
      [
        {
          flag: "--tag <version>, [tag]",
          description:
            "Release tag to use (patch|minor|major|prerelease or v*.*.*[-...]). Also accepted as the first positional argument. Omit to derive it from the message.",
        },
        {
          flag: "--message <text>, [message...]",
          description:
            "Release message or ticket reference. Also accepted as everything after the positional tag, unquoted (e.g. 'tag-release patch fix a bug'). A -bug/-fix suffix bumps patch, -breaking bumps major, -prerelease bumps prerelease; no matching suffix defaults to minor.",
        },
        {
          flag: "--public",
          description: "Publish to the public npm registry",
          defaultValue: "false",
        },
        {
          flag: "--private",
          description: "Publish to the restricted npm registry",
          defaultValue: "false",
        },
        {
          flag: "--no-ci",
          description:
            "Append [skip ci] to the release message (unless it already ends with -no-ci or a GitHub skip-CI keyword) and publish locally (npm, pnpm and JSR) instead of waiting for CI.",
          defaultValue: "false",
        },
        {
          flag: "--git-token <name>",
          description: "Secret name for the git push token",
          defaultValue: "github",
        },
        {
          flag: "--npm-token <name>",
          description: "Secret name for the npm publish token",
          defaultValue: "npm",
        },
        {
          flag: "--git-user <name>",
          description: "Git user name embedded in authenticated pushes",
        },
        {
          flag: "--allow-from-branch",
          description: "Skip the master/main branch guard",
          defaultValue: "false",
        },
        {
          flag: "--jsr-token <name>",
          description:
            "Secret name for the JSR (deno) publish token (optional; JSR also supports ambient/OIDC auth)",
          defaultValue: "jsr",
        },
        {
          flag: "--dry-run",
          description:
            "Rehearse publishing to npm, pnpm and JSR without contacting any registry",
          defaultValue: "false",
        },
        {
          flag: "--version",
          description: "Print the package version and exit",
        },
        {
          flag: "-h, --help",
          description: "Show this help text and exit",
        },
      ],
      [
        "If tag or message are omitted (via flag or positional), the command prompts interactively.",
        "A successful run updates the package version, creates a git tag, pushes tags, and optionally publishes to npm, pnpm and JSR (deno).",
        "Tokens are resolved via the credentials command (env var → OS keychain → legacy .token/.npmtoken file).",
        "A message word starting with '-' (e.g. the -bug/-fix/-breaking/-prerelease suffix) needs a leading -- so it isn't parsed as a flag, e.g. tag-release -- fix login crash -bug",
      ],
      [
        "tag-release patch fix login crash",
        "tag-release -- fix login crash -bug",
        "tag-release prerelease JIRA-1234 preview build --no-ci",
      ]
    );
  }

  /**
   * @description Runs the release script.
   * @summary Orchestrates the entire release process: message/version preparation,
   * git tagging, authenticated push, and conditional npm publish. Mirrors
   * bin/tag-release.sh step for step.
   * @param {ParseArgsResult} args - The parsed command-line arguments
   * @returns {Promise<void>}
   */
  async run(
    args: LoggingConfig &
      typeof DefaultCommandValues & {
        [k in keyof typeof options]: unknown;
      } & { positionals: string[] }
  ): Promise<void> {
    const log = this.log.for(this.run);
    this.ensureReleaseBranch(
      args.allowFromBranch === true || args["allow-from-branch"] === true
    );

    const publishAccessValue =
      args.private === true ? "restricted" : "public";
    const gitTokenName = `${args["git-token"] || "github"}`;
    const npmTokenName = `${args["npm-token"] || "npm"}`;
    const jsrTokenName = `${args["jsr-token"] || "jsr"}`;
    const dryRun =
      args["dry-run"] === true || this.readTagReleaseConfig().dryRun === true;

    // Mirrors bin/tag-release.sh's positional convention, but only consumes the
    // leading positional as the tag when it actually validates as one; otherwise
    // there was no explicit tag and the whole positional list is the message (so a
    // typo'd/omitted tag doesn't silently drop words from the message).
    const { tagArg, messageArg } = parseReleaseInputs(
      args as unknown as Record<string, unknown> & { positionals?: string[] },
      (version) => this.testVersion(version)
    );

    // Matches bin/tag-release.sh's ordering: prepare-release runs right after args
    // are parsed, before message/tag are resolved (which may prompt interactively).
    stagePreparedRelease();

    const rawMessage: string = await this.prepareMessage(messageArg);
    const message = normalizeReleaseMessage(rawMessage, args["no-ci"] === true);

    const suggestedBump = this.deriveBumpType(message);
    const tag: string = await this.prepareVersion(tagArg, suggestedBump);

    // Matches bin/tag-release.sh: commit whatever prepare-release changed, no prompt.
    commitPreparedRelease(tag, message);

    bumpReleaseVersion(tag, message);

    pushRelease(args, gitTokenName, hasSecret, resolveSecret);

    publishRelease({
      message,
      tag,
      publishAccessValue: publishAccessValue as "public" | "restricted",
      dryRun,
      npmTokenName,
      jsrTokenName,
      resolveStrategy: () => this.resolvePublishStrategy(),
      hasSecret,
      resolveSecret,
      log,
    });
  }
}
