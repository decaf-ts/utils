/**
 * @description Option descriptors accepted by the `tag-release` command.
 * @summary Maps the release flags (`message`, `tag`, `public`, `private`, `no-ci`,
 * `git-token`, `npm-token`, `git-user`, `allowFromBranch`, `allow-from-branch`, `jsr-token`,
 * `dry-run`) to their `type`, `short`, and `default` values used when normalizing answers.
 * @type {Object}
 * @property {Object} message - Release message option (`string`, short `m`).
 * @property {Object} tag - Explicit release tag option (`string`, short `t`).
 * @property {Object} public - Publish to the public npm registry (`boolean`, default `false`).
 * @property {Object} private - Publish to the restricted npm registry (`boolean`, default `false`).
 * @property {Object} no-ci - Append a skip-CI flag and publish locally (`boolean`, default `false`).
 * @property {Object} git-token - Secret name for the git push token (`string`, default `"github"`).
 * @property {Object} npm-token - Secret name for the npm publish token (`string`, default `"npm"`).
 * @property {Object} git-user - Git user name embedded in authenticated pushes (`string`).
 * @property {Object} allowFromBranch - Skip the master/main branch guard (`boolean`, default `false`).
 * @property {Object} allow-from-branch - Kebab-case alias of `allowFromBranch` (`boolean`, default `false`).
 * @property {Object} jsr-token - Secret name for the JSR publish token (`string`, default `"jsr"`).
 * @property {Object} dry-run - Rehearse publishing without contacting registries (`boolean`, default `false`).
 * @memberOf module:utils
 */
export const options = {
  message: {
    type: "string",
    short: "m",
  },
  tag: {
    type: "string",
    short: "t",
    default: undefined,
  },
  public: {
    type: "boolean",
    default: false,
  },
  private: {
    type: "boolean",
    default: false,
  },
  "no-ci": {
    type: "boolean",
    default: false,
  },
  "git-token": {
    type: "string",
    default: "github",
  },
  "npm-token": {
    type: "string",
    default: "npm",
  },
  "git-user": {
    type: "string",
    default: undefined,
  },
  allowFromBranch: {
    type: "boolean",
    default: false,
  },
  "allow-from-branch": {
    type: "boolean",
    default: false,
  },
  "jsr-token": {
    type: "string",
    default: "jsr",
  },
  "dry-run": {
    type: "boolean",
    default: false,
  },
};
