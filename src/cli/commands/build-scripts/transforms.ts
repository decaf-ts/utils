import fs from "fs";
import path from "path";
import * as ts from "typescript";
import { SourceFile } from "typescript";
import { Logging } from "@decaf-ts/logging";

const KNOWN_FILE_EXTENSION_PATTERN =
  /\.(?:d\.(?:mts|cts|ts)|mts|cts|tsx|ts|mjs|cjs|jsx|js|json)$/i;

/**
 * @description Checks whether a path already carries a known source or asset extension.
 * @summary Tests the basename against known TypeScript, JavaScript, and JSON extensions
 * (including declaration extensions) so rewriting logic leaves explicit specifiers alone.
 * @param {string} rawPath - Path or module specifier to inspect.
 * @returns {boolean} `true` when the basename ends with a known extension.
 * @function hasKnownFileExtension
 * @example
 * hasKnownFileExtension("./index.ts"); // true
 * hasKnownFileExtension("./index"); // false
 * @memberOf module:utils
 */
export function hasKnownFileExtension(rawPath: string) {
  return KNOWN_FILE_EXTENSION_PATTERN.test(path.basename(rawPath));
}

/**
 * @description Replaces (or adds) the extension of a file path.
 * @summary Parses the path and joins the original directory with the file name plus the
 * supplied extension, discarding any existing extension.
 * @param {string} filePath - Source file path whose extension should be replaced.
 * @param {string} extension - Replacement extension including the leading dot (e.g. `.cjs`).
 * @returns {string} The path with the new extension.
 * @function withExtension
 * @example
 * withExtension("lib/esm/index.js", ".cjs"); // "lib/esm/index.cjs"
 * @memberOf module:utils
 */
export function withExtension(filePath: string, extension: string) {
  const parsed = path.parse(filePath);
  return path.join(parsed.dir, `${parsed.name}${extension}`);
}

/**
 * @description Determines whether a file lives under the project's `src` directory.
 * @summary Resolves the file path relative to the current working directory and checks
 * whether the normalized relative path is `src` or starts with `src/`.
 * @param {string} fileName - Absolute or relative file name to classify.
 * @returns {boolean} `true` when the file is within `src`.
 * @function isSourceFile
 * @example
 * const isSrc = isSourceFile(path.join(process.cwd(), "src", "index.ts"));
 * @memberOf module:utils
 */
export function isSourceFile(fileName: string) {
  const relative = path.relative(process.cwd(), fileName);
  const normalized = relative.split(path.sep).join("/");
  return normalized === "src" || normalized.startsWith("src/");
}

/**
 * @description Filters TypeScript file names according to test inclusion settings.
 * @summary Returns every provided file name when `includeTests` is `true`; otherwise keeps
 * only files located under `src` via {@link isSourceFile}.
 * @param {string[]} fileNames - Candidate file names from the TypeScript config.
 * @param {boolean} includeTests - Whether test files should be kept.
 * @returns {string[]} The filtered list of file names.
 * @function selectTsFileNames
 * @example
 * const files = selectTsFileNames(tsConfig.fileNames, false);
 * @memberOf module:utils
 */
export function selectTsFileNames(fileNames: string[], includeTests: boolean) {
  return includeTests ? fileNames : fileNames.filter(isSourceFile);
}

/**
 * @description Resolves a relative source specifier to an existing file candidate.
 * @summary For relative specifiers without a known extension, probes the path plus common
 * TypeScript, JavaScript, and JSON extensions as well as `index.*` directory entries, and
 * returns the first existing regular file. Non-relative specifiers return `null`.
 * @param {string} source - Module specifier as written in the importing file.
 * @param {string} importer - Absolute path of the importing file.
 * @returns {string | null} The resolved absolute file path, or `null` when none exists.
 * @function resolveRelativeSourceCandidate
 * @example
 * const resolved = resolveRelativeSourceCandidate("./helpers", "/repo/src/index.ts");
 * @memberOf module:utils
 */
export function resolveRelativeSourceCandidate(
  source: string,
  importer: string
): string | null {
  if (!source.startsWith("./") && !source.startsWith("../")) return null;

  const importerDir = path.dirname(importer);
  const absolute = path.resolve(importerDir, source);
  const candidates = hasKnownFileExtension(source)
    ? [absolute]
    : [
        absolute,
        `${absolute}.ts`,
        `${absolute}.tsx`,
        `${absolute}.mts`,
        `${absolute}.cts`,
        `${absolute}.js`,
        `${absolute}.mjs`,
        `${absolute}.cjs`,
        `${absolute}.json`,
        path.join(absolute, "index.ts"),
        path.join(absolute, "index.tsx"),
        path.join(absolute, "index.mts"),
        path.join(absolute, "index.cts"),
        path.join(absolute, "index.js"),
        path.join(absolute, "index.mjs"),
        path.join(absolute, "index.cjs"),
        path.join(absolute, "index.json"),
      ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore and continue probing other candidates
    }
  }

  return null;
}

/**
 * @description Creates a TypeScript transformer that rewrites relative module specifiers.
 * @summary Rewrites extensionless relative `import`, `export ... from`, dynamic `import()`,
 * and `require()` specifiers to point at the emitted files with the supplied extension,
 * resolving directories to `index` files and caching resolution results per source directory.
 * Passing `.js` keeps emitted ESM specifiers valid in Node.js.
 * @param {string} [ext=".cjs"] - Output extension appended to rewritten specifiers.
 * @returns {function(ts.TransformationContext): function(ts.SourceFile): ts.SourceFile} A transformer factory for `program.emit`.
 * @function cjs2Transformer
 * @example
 * const transformer = cjs2Transformer(".js");
 * @memberOf module:utils
 */
export const cjs2Transformer = (ext = ".cjs") => {
  const log = Logging.for("BuildScripts").for(cjs2Transformer);
  const resolutionCache = new Map<string, string>();

  return (transformationContext: ts.TransformationContext) => {
    return (sourceFile: ts.SourceFile) => {
      const sourceDir = path.dirname(sourceFile.fileName);

      function resolvePath(importPath: string) {
        const cacheKey = JSON.stringify([sourceDir, importPath]);
        const cachedValue = resolutionCache.get(cacheKey);
        if (cachedValue != null) return cachedValue;

        let resolvedPath = importPath;
        try {
          resolvedPath = path.resolve(sourceDir, resolvedPath + ".ts");
        } catch (error: unknown) {
          throw new Error(`Failed to resolve path ${importPath}: ${error}`);
        }
        let stat;
        try {
          stat = fs.statSync(resolvedPath);
        } catch (e: unknown) {
          try {
            log.verbose(
              `Testing existence of path ${resolvedPath} as a folder defaulting to index file`
            );
            stat = fs.statSync(resolvedPath.replace(/\.ts$/gm, ""));
          } catch (e2: unknown) {
            throw new Error(
              `Failed to resolve path ${importPath}: ${e}, ${e2}`
            );
          }
        }
        if (stat.isDirectory())
          resolvedPath = resolvedPath.replace(/\.ts$/gm, "/index.ts");

        if (path.isAbsolute(resolvedPath)) {
          const extension =
            (/\.tsx?$/.exec(path.basename(resolvedPath)) || [])[0] || void 0;

          resolvedPath =
            "./" +
            path.relative(
              sourceDir,
              path.resolve(
                path.dirname(resolvedPath),
                path.basename(resolvedPath, extension) + ext
              )
            );
        }

        resolutionCache.set(cacheKey, resolvedPath);
        return resolvedPath;
      }

      function visitNode(node: ts.Node): ts.VisitResult<ts.Node> {
        if (shouldMutateModuleSpecifier(node)) {
          if (ts.isImportDeclaration(node)) {
            const resolvedPath = resolvePath(node.moduleSpecifier.text);
            const newModuleSpecifier =
              transformationContext.factory.createStringLiteral(resolvedPath);
            return transformationContext.factory.updateImportDeclaration(
              node,
              node.modifiers,
              node.importClause,
              newModuleSpecifier,
              undefined
            );
          } else if (ts.isExportDeclaration(node)) {
            const resolvedPath = resolvePath(node.moduleSpecifier.text);
            const newModuleSpecifier =
              transformationContext.factory.createStringLiteral(resolvedPath);
            return transformationContext.factory.updateExportDeclaration(
              node,
              node.modifiers,
              node.isTypeOnly,
              node.exportClause,
              newModuleSpecifier,
              undefined
            );
          }
        } else if (ts.isCallExpression(node)) {
          const moduleSpecifier = getCallExpressionModuleSpecifier(node);
          if (
            moduleSpecifier &&
            isRelativePathWithoutExtension(moduleSpecifier.text)
          ) {
            const resolvedPath = resolvePath(moduleSpecifier.text);
            const newModuleSpecifier =
              transformationContext.factory.createStringLiteral(resolvedPath);
            const updatedArguments = node.arguments.map((arg, index) =>
              index === 0 ? newModuleSpecifier : arg
            );
            return transformationContext.factory.updateCallExpression(
              node,
              node.expression,
              node.typeArguments,
              transformationContext.factory.createNodeArray(updatedArguments)
            );
          }
        }

        return ts.visitEachChild(node, visitNode, transformationContext);
      }

      function shouldMutateModuleSpecifier(node: ts.Node): node is (
        | ts.ImportDeclaration
        | ts.ExportDeclaration
      ) & {
        moduleSpecifier: ts.StringLiteral;
      } {
        if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node))
          return false;

        if (node.moduleSpecifier === undefined) return false;
        // only when module specifier is valid
        if (!ts.isStringLiteral(node.moduleSpecifier)) return false;
        return isRelativePathWithoutExtension(node.moduleSpecifier.text);
      }

      function isRelativePathWithoutExtension(rawPath: string) {
        if (!rawPath.startsWith("./") && !rawPath.startsWith("../"))
          return false;
        return !hasKnownFileExtension(rawPath);
      }

      function getCallExpressionModuleSpecifier(
        node: ts.CallExpression
      ): ts.StringLiteral | undefined {
        if (
          isDynamicImportCall(node) &&
          node.arguments.length > 0 &&
          ts.isStringLiteral(node.arguments[0])
        ) {
          return node.arguments[0];
        }
        if (
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require" &&
          node.arguments.length > 0 &&
          ts.isStringLiteral(node.arguments[0])
        ) {
          return node.arguments[0];
        }
        return undefined;
      }

      function isDynamicImportCall(node: ts.CallExpression) {
        return node.expression.kind === ts.SyntaxKind.ImportKeyword;
      }

      return ts.visitNode(sourceFile, visitNode) as SourceFile;
    };
  };
};
