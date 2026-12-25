import { Command } from "../command";
import { CommandOptions } from "../types";
import { DefaultCommandOptions, DefaultCommandValues } from "../constants";
import { withCommonOptions } from "../options";
import {
  dispatchReleaseChainWorkflow,
  runReleaseChain,
} from "../../release-chain";
import { getPackage } from "../../utils";
import { LoggingConfig } from "@decaf-ts/logging";
import { execSync } from "node:child_process";
import { printCommandHelp } from "./help.command";

const releaseChainArgs = {
  meta: {
    type: "string",
    default: process.env.RELEASE_CHAIN_META_REPO_URL || "",
  },
  branch: {
    type: "string",
    default:
      process.env.RELEASE_CHAIN_BRANCH ||
      process.env.GITHUB_REF_NAME ||
      "main",
  },
  current: {
    type: "string",
    default:
      process.env.RELEASE_CHAIN_CURRENT || process.env.GITHUB_REPOSITORY || "",
  },
  package: {
    type: "string",
    default: "",
  },
  token: {
    type: "string",
    default: process.env.RELEASE_CHAIN_TOKEN || "",
  },
  submoduleFile: {
    type: "string",
    default: process.env.RELEASE_CHAIN_FILE || "",
  },
  submodulePath: {
    type: "string",
    default: process.env.RELEASE_CHAIN_FILE_PATH || "",
  },
  workflow: {
    type: "string",
    default: process.env.RELEASE_CHAIN_WORKFLOW || "release-chain.yaml",
  },
  repo: {
    type: "string",
    default: process.env.RELEASE_CHAIN_REPO || "",
  },
  ref: {
    type: "string",
    default: process.env.RELEASE_CHAIN_REF || "",
  },
  targetBase: {
    type: "string",
    default: process.env.RELEASE_CHAIN_TARGET || "",
  },
};

type ReleaseChainAnswerMap = {
  [K in keyof typeof releaseChainArgs]: unknown;
};

/**
 * @class ReleaseChainCommand
 * @extends {Command}
 * @description Runs the decaf-ts release-chain propagation locally.
 * @summary Discovers the package name and release metadata, then updates downstream
 * repositories in the release chain, accepting branch, repository, token, and
 * submodule overrides from options or environment variables.
 * @example
 * import { ReleaseChainCommand } from "@decaf-ts/utils";
 * await new ReleaseChainCommand().executeWith({ branch: "main", package: "@decaf-ts/utils" });
 * @memberOf module:utils
 */
export class ReleaseChainCommand extends Command<
  CommandOptions<typeof releaseChainArgs>,
  void
> {
  /**
   * @static
   * @description Declarative CLI metadata for the `chain` release-chain command.
   * @summary Defines the command flags, aliases, help text, and shared options.
   * @type {CommandDefinition}
   */
  static override definition = withCommonOptions(
    {
      name: "chain",
      aliases: ["run"],
      description: "Run release chain locally",
      options: [
        {
          name: "branch",
          flag: "--branch <name>",
          description: "Branch to update downstream repositories",
          type: "string",
        },
        {
          name: "current",
          flag: "--current <owner/repo>",
          description:
            "Current repository slug to resume after in the chain",
          type: "string",
        },
        {
          name: "package",
          flag: "--package <name>",
          description: "Override detected package name for dependency updates",
          type: "string",
        },
        {
          name: "token",
          flag: "--token <token>",
          description: "GitHub token for cloning and pushing",
          type: "string",
        },
        {
          name: "submoduleFile",
          flag: "--submodule-file <file>",
          description:
            "Override submodule file name (default .gitsubmodule)",
          type: "string",
        },
        {
          name: "submodulePath",
          flag: "--submodule-path <path>",
          description: "Use a local submodule file instead of downloading",
          type: "string",
        },
        {
          name: "targetBase",
          flag: "--target-base <branch>",
          description:
            "Base branch to open downstream pull requests against",
          type: "string",
        },
      ],
      helpAfter:
        "\nThis command resolves missing meta, branch, and package values from git and environment variables when possible.",
    },
    "Show release-chain version"
  );

  constructor() {
    super(
      "ReleaseChain",
      Object.assign({}, DefaultCommandOptions, releaseChainArgs) as CommandOptions<
        typeof releaseChainArgs
      >,
    );
  }

  protected override help(): void {
    printCommandHelp(
      this.log,
      "release-chain",
      "Run the release-chain workflow locally across repositories.",
      "release-chain [options]",
      [
        { flag: "--meta <url>", description: "Meta repository URL" },
        {
          flag: "--branch <name>",
          description: "Branch to update downstream repositories",
          defaultValue: "main or detected branch",
        },
        {
          flag: "--current <owner/repo>",
          description: "Current repository slug to resume after in the chain",
        },
        {
          flag: "--package <name>",
          description: "Override detected package name",
        },
        {
          flag: "--token <token>",
          description: "GitHub token for cloning and pushing",
        },
        {
          flag: "--submodule-file <file>",
          description: "Override submodule file name",
        },
        {
          flag: "--submodule-path <path>",
          description: "Use a local submodule file instead of downloading",
        },
        {
          flag: "--target-base <branch>",
          description: "Base branch for downstream pull requests",
        },
        {
          flag: "-h, --help",
          description: "Show this help text and exit",
        },
      ],
      [
        "Missing meta or branch values are detected from git and environment variables when possible.",
      ]
    );
  }

  protected async run(
    options: LoggingConfig &
      typeof DefaultCommandValues &
      ReleaseChainAnswerMap,
  ): Promise<void> {
    const answerMap = options as ReleaseChainAnswerMap;
    const packageName =
      (answerMap.package as string) ||
      (getPackage(process.cwd()) as { name?: string })?.name;
    if (!packageName) {
      throw new Error("Unable to determine package name");
    }
    const metaRepo = (answerMap.meta as string) || detectRemoteUrl();
    if (!metaRepo) {
      throw new Error("A meta repository URL is required");
    }
    const branch = (answerMap.branch as string) || detectBranch();

    await runReleaseChain({
      metaRepoUrl: metaRepo,
      branch,
      currentRepo: answerMap.current as string,
      packageName,
      token: answerMap.token as string,
      submoduleFile: (answerMap.submoduleFile as string) || undefined,
      submodulePath: (answerMap.submodulePath as string) || undefined,
      targetBaseBranch: (answerMap.targetBase as string) || undefined,
    });
  }
}

/**
 * @class ReleaseChainDispatchCommand
 * @extends {Command}
 * @description Dispatches the GitHub Actions release-chain workflow.
 * @summary Triggers the release-chain workflow with explicit branch, repository, workflow,
 * ref, token, and target-base inputs, falling back to git detection for missing values.
 * @example
 * import { ReleaseChainDispatchCommand } from "@decaf-ts/utils";
 * await new ReleaseChainDispatchCommand().executeWith({ repo: "decaf-ts/core", ref: "main" });
 * @memberOf module:utils
 */
export class ReleaseChainDispatchCommand extends Command<
  CommandOptions<typeof releaseChainArgs>,
  void
> {
  /**
   * @static
   * @description Declarative CLI metadata for the `dispatch` release-chain command.
   * @summary Defines the command flags, help text, and shared options.
   * @type {CommandDefinition}
   */
  static override definition = withCommonOptions(
    {
      name: "dispatch",
      description:
        "Dispatch the GitHub Actions release-chain workflow with explicit inputs",
      options: [
        {
          name: "branch",
          flag: "--branch <name>",
          description: "Branch to evaluate in downstream repositories",
          type: "string",
        },
        {
          name: "current",
          flag: "--current <owner/repo>",
          description: "Repository slug that triggered the release chain",
          type: "string",
        },
        {
          name: "workflow",
          flag: "--workflow <file>",
          description: "Workflow file name (default release-chain.yaml)",
          type: "string",
        },
        {
          name: "repo",
          flag: "--repo <owner/repo>",
          description: "Target repository slug where the workflow lives",
          type: "string",
        },
        {
          name: "token",
          flag: "--token <token>",
          description: "GitHub token for dispatching workflows",
          type: "string",
        },
        {
          name: "ref",
          flag: "--ref <ref>",
          description: "Git ref to dispatch the workflow on",
          type: "string",
        },
        {
          name: "targetBase",
          flag: "--target-base <branch>",
          description:
            "Base branch to open downstream pull requests against",
          type: "string",
        },
      ],
      helpAfter:
        "\nThis command dispatches the GitHub Actions workflow directly and falls back to git detection for missing meta or branch values.",
    },
    "Show release-chain version"
  );

  constructor() {
    super(
      "ReleaseChainDispatch",
      Object.assign({}, DefaultCommandOptions, releaseChainArgs) as CommandOptions<
        typeof releaseChainArgs
      >,
    );
  }

  protected override help(): void {
    printCommandHelp(
      this.log,
      "release-chain-dispatch",
      "Dispatch the release-chain GitHub Actions workflow.",
      "release-chain-dispatch [options]",
      [
        { flag: "--meta <url>", description: "Meta repository URL" },
        {
          flag: "--branch <name>",
          description: "Branch to evaluate in downstream repositories",
          defaultValue: "main or detected branch",
        },
        {
          flag: "--current <owner/repo>",
          description: "Repository slug that triggered the release chain",
        },
        {
          flag: "--workflow <file>",
          description: "Workflow file name",
          defaultValue: "release-chain.yaml",
        },
        {
          flag: "--repo <owner/repo>",
          description: "Target repository slug where the workflow lives",
        },
        {
          flag: "--token <token>",
          description: "GitHub token for dispatching workflows",
        },
        {
          flag: "--ref <ref>",
          description: "Git ref to dispatch the workflow on",
        },
        {
          flag: "--target-base <branch>",
          description: "Base branch for downstream pull requests",
        },
        {
          flag: "-h, --help",
          description: "Show this help text and exit",
        },
      ],
      [
        "Missing meta or branch values are detected from git and environment variables when possible.",
      ]
    );
  }

  protected async run(
    options: LoggingConfig &
      typeof DefaultCommandValues &
      ReleaseChainAnswerMap,
  ): Promise<void> {
    const answerMap = options as ReleaseChainAnswerMap;
    const metaRepo = (answerMap.meta as string) || detectRemoteUrl();
    if (!metaRepo) {
      throw new Error("A meta repository URL is required");
    }

    const branch = (answerMap.branch as string) || detectBranch();

    await dispatchReleaseChainWorkflow({
      metaRepoUrl: metaRepo,
      branch,
      workflowFile: (answerMap.workflow as string) || "release-chain.yaml",
      repoSlug: answerMap.repo as string,
      currentRepo: answerMap.current as string,
      token: answerMap.token as string,
      ref: (answerMap.ref as string) || branch,
      targetBaseBranch: (answerMap.targetBase as string) || undefined,
    });
  }
}

function detectRemoteUrl(): string | undefined {
  try {
    return execSync("git config --get remote.origin.url", {
      encoding: "utf8",
    }).trim();
  } catch {
    return undefined;
  }
}

function detectBranch(): string {
  try {
    return execSync("git rev-parse --abbrev-ref HEAD", {
      encoding: "utf8",
    }).trim();
  } catch {
    return "main";
  }
}
