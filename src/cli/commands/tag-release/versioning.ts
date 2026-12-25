import { execSync } from "node:child_process";
import { Logger } from "@decaf-ts/logging";
import {
  SemVersion,
  SemVersionRegex,
  BugFlag,
  FixFlag,
  BreakingFlag,
  PrereleaseFlag,
  stripSkipCiSuffix,
} from "../../../utils/constants";
import { UserInput } from "../../../input/input";

/**
 * @description Ensures releases are executed from the main branch.
 * @summary Reads the current git branch and throws unless it is `master` or `main`, or
 * `allowFromBranch` is set.
 * @param {boolean} [allowFromBranch=false] - Skip the branch guard when `true`.
 * @returns {void}
 * @throws {Error} When run from a branch other than `master` or `main` and not allowed.
 * @function ensureReleaseBranch
 * @example
 * ensureReleaseBranch(false);
 * @memberOf module:utils
 */
export function ensureReleaseBranch(allowFromBranch = false): void {
  if (allowFromBranch) return;
  const currentBranch = execSync("git rev-parse --abbrev-ref HEAD", {
    cwd: process.cwd(),
    encoding: "utf8",
  }).trim();
  if (currentBranch !== "master" && currentBranch !== "main") {
    throw new Error(
      `release must be run from 'master' or 'main' branch. Current branch: ${currentBranch}`
    );
  }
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
 * @function deriveBumpType
 * @memberOf module:utils
 */
export function deriveBumpType(message: string): string {
  const stripped = stripSkipCiSuffix(message);
  if (stripped.endsWith(BreakingFlag)) return SemVersion.MAJOR;
  if (stripped.endsWith(BugFlag) || stripped.endsWith(FixFlag))
    return SemVersion.PATCH;
  if (stripped.endsWith(PrereleaseFlag)) return SemVersion.PRERELEASE;
  return SemVersion.MINOR;
}

/**
 * @description Validates a release version or predefined bump keyword.
 * @summary Normalizes the input to lowercase and accepts the semantic-version bump
 * keywords (`patch`, `minor`, `major`, `prerelease`) or a string matching the semantic
 * version pattern; anything else resolves to `undefined`.
 * @param {Logger} log - Logger used for verbose validation output.
 * @param {string} version - Candidate version or bump keyword.
 * @returns {string | undefined} The normalized valid version/keyword, or `undefined` when invalid.
 * @function testVersion
 * @example
 * testVersion(log, "patch"); // "patch"
 * @memberOf module:utils
 */
export function testVersion(
  log: Logger,
  version: string
): string | undefined {
  const fnLog = log.for(testVersion);
  version = version.trim().toLowerCase();
  switch (version) {
    case SemVersion.PATCH:
    case SemVersion.MINOR:
    case SemVersion.MAJOR:
    case SemVersion.PRERELEASE:
      fnLog.verbose(`Using provided SemVer update: ${version}`, 1);
      return version;
    default:
      fnLog.verbose(
        `Testing provided version for SemVer compatibility: ${version}`,
        1
      );
      if (!new RegExp(SemVersionRegex).test(version)) {
        fnLog.debug(`Invalid version number: ${version}`);
        return undefined;
      }
      fnLog.verbose(`version approved: ${version}`, 1);
      return version;
  }
}

/**
 * @description Resolves the release version tag, prompting when not provided.
 * @summary Uses an explicit valid tag when given; otherwise lists recent git tags, asks
 * whether to accept the suggested bump, and falls back to prompting for a valid version.
 * @param {Logger} log - Logger used for progress output.
 * @param {string | undefined} tag - Explicit tag supplied by the user, if any.
 * @param {string} suggested - Bump keyword derived from the release message.
 * @returns {Promise<string>} The validated release version tag.
 * @function prepareVersion
 * @example
 * const tag = await prepareVersion(log, undefined, "patch");
 * @memberOf module:utils
 */
export async function prepareVersion(
  log: Logger,
  tag: string | undefined,
  suggested: string
): Promise<string> {
  const fnLog = log.for(prepareVersion);
  const validated = testVersion(log, (tag as string) || "");
  if (validated) return validated;

  fnLog.verbose("No release version provided. Deriving one from the message:");
  fnLog.info(`Listing latest git tags:`);
  execSync("git tag --sort=-taggerdate | head -n 5", {
    cwd: process.cwd(),
    stdio: "inherit",
  });

  const useSuggested = await UserInput.askConfirmation(
    "tag-suggestion",
    `Use '${suggested}' as the version bump?`,
    true
  );
  if (useSuggested) return suggested;

  return await UserInput.insistForText(
    "tag",
    "Enter the new tag number (patch|minor|major|prerelease or v*.*.*[-...])",
    (val) => !!testVersion(log, val.toString())
  );
}

/**
 * @description Resolves the release message, prompting when not provided.
 * @summary Returns the supplied message unchanged or prompts for a non-empty message
 * (longer than five characters) that may carry a `-bug`/`-fix`/`-breaking`/`-prerelease`
 * bump suffix.
 * @param {Logger} log - Logger used for progress output.
 * @param {string} [message] - Release message supplied by the user, if any.
 * @returns {Promise<string>} The resolved release message.
 * @function prepareMessage
 * @example
 * const message = await prepareMessage(log, "JIRA-1 fix login -bug");
 * @memberOf module:utils
 */
export async function prepareMessage(
  log: Logger,
  message?: string
): Promise<string> {
  const fnLog = log.for(prepareMessage);
  if (!message) {
    fnLog.verbose("No release message provided. Prompting for one");
    return await UserInput.insistForText(
      "message",
      "What should be the release message/ticket? (end with -bug/-fix, -breaking or -prerelease to pick the version bump; no matching suffix defaults to minor)",
      (val) => !!val && val.toString().length > 5
    );
  }
  return message;
}
