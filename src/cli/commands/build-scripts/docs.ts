import path from "path";
import { Logger } from "@decaf-ts/logging";
import {
  copyFile,
  getFileSizeZipped,
  patchFile,
  runCommand,
} from "../../../utils";
import { PACKAGE_SIZE_STRING } from "./helpers";

/**
 * @description Context for generating a project's documentation site.
 * @summary Supplies the logger and the mutable replacement map that receives the computed
 * package size before placeholders are patched into `README.md`.
 * @typedef {Object} BuildDocsContext
 * @property {Logger} log - Logger used to report documentation build issues.
 * @property {Record<string, string>} replacements - Placeholder-to-value map; updated with `PACKAGE_SIZE_STRING`.
 * @memberOf module:utils
 */
export type BuildDocsContext = {
  log: Logger;
  replacements: Record<string, string>;
};

/**
 * @description Generates the project documentation site and stages related resources.
 * @summary Installs transient `better-docs`/`taffydb` tooling without saving it, generates
 * the README via markdown-include, builds HTML docs with JSDoc/better-docs, removes the
 * transient tooling, copies workdocs assets/reports/resources and the license into `docs`,
 * then computes the zipped `dist` size and patches `README.md` placeholders. Failures to
 * compute the package size or patch the README are tolerated.
 * @param {BuildDocsContext} ctx - Documentation build context.
 * @returns {Promise<void>} A promise that resolves once docs generation and staging finished.
 * @function buildProjectDocs
 * @example
 * await buildProjectDocs({ log, replacements: {} });
 * @memberOf module:utils
 */
export async function buildProjectDocs(ctx: BuildDocsContext) {
  // `--no-save` keeps the transient jsdoc tooling out of package.json /
  // package-lock.json; `--include=dev` prevents npm from pruning
  // devDependencies under NODE_ENV=production (which would break tsc).
  // Both flags apply to the uninstall too, so the reconciliation never
  // rewrites the manifest or the lockfile (SAA-751 finding 2).
  await runCommand(
    `npm install --no-save --include=dev better-docs taffydb`
  ).promise;
  await runCommand(`npx markdown-include ./workdocs/readme-md.json`).promise;
  await runCommand(
    `npx jsdoc -c ./workdocs/jsdocs.json -t ./node_modules/better-docs`
  ).promise;
  await runCommand(
    `npm remove --no-save --include=dev better-docs taffydb`
  ).promise;
  [
    {
      src: "workdocs/assets",
      dest: "./docs/workdocs/assets",
    },
    {
      src: "workdocs/reports/coverage",
      dest: "./docs/workdocs/reports/coverage",
    },
    {
      src: "workdocs/reports/html",
      dest: "./docs/workdocs/reports/html",
    },
    {
      src: "workdocs/resources",
      dest: "./docs/workdocs/resources",
    },
    {
      src: "LICENSE.md",
      dest: "./docs/LICENSE.md",
    },
  ].forEach((f) => {
    const { src, dest } = f;
    copyFile(src, dest);
  });

  // patch ./README.md file to replace version/package/package size strings
  try {
    const sizeKb = await getFileSizeZipped(
      path.resolve(path.join(process.cwd(), "dist"))
    );
    ctx.replacements[PACKAGE_SIZE_STRING] = `${sizeKb} KB`;
  } catch {
    // if we couldn't compute size, leave placeholder or set to unknown
    ctx.replacements[PACKAGE_SIZE_STRING] = "unknown";
  }

  // Patch README.md in project root
  try {
    patchFile("./README.md", ctx.replacements);
  } catch (e: unknown) {
    const log = ctx.log.for(buildProjectDocs);
    log.verbose(`Failed to patch README.md: ${e}`);
  }
}
