import fs from "fs";
import path from "path";
import { getPackage, patchFile } from "../../../utils";
import { Logger } from "@decaf-ts/logging";
import {
  COMMIT_STRING,
  FULL_VERSION_STRING,
  PACKAGE_STRING,
  VERSION_STRING,
} from "./helpers";

/**
 * @description Context for patching emitted build output files.
 * @summary Supplies the logger, generic placeholder replacements, and the git commit/full
 * version values used while rewriting version and package placeholders.
 * @typedef {Object} PatchFilesContext
 * @property {Logger} log - Logger used to report patching progress.
 * @property {Record<string, string>} replacements - Placeholder-to-value map applied via `patchFile`.
 * @property {string} commitHash - Short git commit hash injected into `COMMIT` assignments.
 * @property {string} fullVersion - `version-commit` string injected into `FULL_VERSION` assignments.
 * @memberOf module:utils
 */
export type PatchFilesContext = {
  log: Logger;
  replacements: Record<string, string>;
  commitHash: string;
  fullVersion: string;
};

/**
 * @description Patches version, commit, and package placeholders in build output.
 * @summary Recursively rewrites `VERSION`, `COMMIT`, `FULL_VERSION`, and `PACKAGE_NAME`
 * placeholder assignments in the emitted directory (or single file) with values from
 * `package.json` and the supplied context, then applies additional replacements through
 * `patchFile`. Existing files are only rewritten when their content changes.
 * @param {string} p - Directory (or file) of built output to patch.
 * @param {PatchFilesContext} ctx - Patching context with logger and replacement values.
 * @returns {void}
 * @function patchFiles
 * @example
 * patchFiles("lib", { log, replacements: {}, commitHash: "abc1234", fullVersion: "1.0.0-abc1234" });
 * @memberOf module:utils
 */
export function patchFiles(p: string, ctx: PatchFilesContext) {
  const log = ctx.log.for(patchFiles);
  const { name, version } = getPackage() as any;
  log.info(`Patching ${name} ${version} module in ${p}...`);
  const stat = fs.statSync(p);
  const patchVersionAndPackage = (content: string) => {
    let patched = content;
    // Patch public VERSION assignments without mutating internal VERSION_STRING constants.
    patched = patched.replace(
      /((?:^|[\s;,(])(?:const|let|var)\s+VERSION\s*=\s*["'])##VERSION##(["'])/gm,
      `$1${version}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])(?:const|let|var)\s+COMMIT\s*=\s*["'])##COMMIT##(["'])/gm,
      `$1${ctx.commitHash}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])(?:const|let|var)\s+FULL_VERSION\s*=\s*["'])##FULL_VERSION##(["'])/gm,
      `$1${ctx.fullVersion}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])(?:exports|module\.exports)\.VERSION\s*=\s*["'])##VERSION##(["'])/gm,
      `$1${version}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])(?:exports|module\.exports)\.COMMIT\s*=\s*["'])##COMMIT##(["'])/gm,
      `$1${ctx.commitHash}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])(?:exports|module\.exports)\.FULL_VERSION\s*=\s*["'])##FULL_VERSION##(["'])/gm,
      `$1${ctx.fullVersion}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])\w+\.VERSION\s*=\s*["'])##VERSION##(["'])/gm,
      `$1${version}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])\w+\.COMMIT\s*=\s*["'])##COMMIT##(["'])/gm,
      `$1${ctx.commitHash}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])\w+\.FULL_VERSION\s*=\s*["'])##FULL_VERSION##(["'])/gm,
      `$1${ctx.fullVersion}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])(?:const|let|var)\s+PACKAGE_NAME\s*=\s*["'])##PACKAGE##(["'])/gm,
      `$1${name}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])(?:exports|module\.exports)\.PACKAGE_NAME\s*=\s*["'])##PACKAGE##(["'])/gm,
      `$1${name}$2`
    );
    patched = patched.replace(
      /((?:^|[\s;,(])\w+\.PACKAGE_NAME\s*=\s*["'])##PACKAGE##(["'])/gm,
      `$1${name}$2`
    );
    return patched;
  };
  if (stat.isDirectory())
    fs.readdirSync(p, { withFileTypes: true, recursive: true })
      .filter((p) => p.isFile())
      .forEach((file) => {
        const filePath = path.join(file.parentPath, file.name);
        const content = fs.readFileSync(filePath, "utf8");
        const patched = patchVersionAndPackage(content);
        if (patched !== content) fs.writeFileSync(filePath, patched, "utf8");
        patchFile(
          filePath,
          Object.entries(ctx.replacements).reduce(
            (acc: Record<string, any>, [key, val]) => {
              if (
                [
                  VERSION_STRING,
                  COMMIT_STRING,
                  FULL_VERSION_STRING,
                  PACKAGE_STRING,
                ].includes(key)
              )
                return acc;
              acc[key] = val;
              return acc;
            },
            {}
          )
        );
      });
  log.verbose(`Module ${name} ${version} patched in ${p}...`);
}
