import { dirname, isAbsolute, join, resolve } from "node:path";
import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import {
  DependencyTypeFailure,
  dependencyTypeFiles as worktreeLookupFiles,
} from "../editor/dependencyTypeFiles.ts";
import { fileTextVersion, isTextEditorPath } from "../editor/location.ts";
import { validatePath } from "../git/validation.ts";
import { readWebpackConfig } from "./config.ts";
import {
  WEBPACK_SOURCE_MAX_BYTES,
  type WebpackAliasResult,
  type WebpackImportRequest,
} from "./contracts.ts";

const configNames = [".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"].map(
  (extension) => `webpack.config${extension}`,
);
const sourceName = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

function selectedModule(
  path: string,
  { source, offset }: WebpackImportRequest,
) {
  if (
    !sourceName.test(path) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= source.length
  )
    return;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const token = ts.getTokenAtPosition(file, offset);
  if (
    !ts.isStringLiteralLike(token) ||
    offset < token.getStart(file) ||
    offset >= token.getEnd()
  )
    return;
  const { parent } = token;
  if (
    (ts.isImportDeclaration(parent) && parent.moduleSpecifier === token) ||
    (ts.isExportDeclaration(parent) && parent.moduleSpecifier === token) ||
    (ts.isImportCall(parent) && parent.arguments[0] === token)
  )
    return token.text;
}

type AliasMatch = { suffix: string } | { capture: string };

function matchWebpackAlias(
  name: string,
  specifier: string,
): AliasMatch | undefined {
  if (name.length > 1 && isAbsolute(name) && name.endsWith("/"))
    name = name.slice(0, -1);
  if (name.endsWith("$")) {
    return name.slice(0, -1) === specifier ? { suffix: "" } : undefined;
  }
  const wildcard = name.indexOf("*");
  if (wildcard !== -1 && wildcard === name.lastIndexOf("*")) {
    const before = name.slice(0, wildcard);
    const after = name.slice(wildcard + 1);
    if (
      specifier.length >= before.length + after.length &&
      specifier.startsWith(before) &&
      specifier.endsWith(after)
    )
      return {
        capture: specifier.slice(
          before.length,
          specifier.length - after.length,
        ),
      };
    return;
  }
  if (specifier === name || specifier.startsWith(`${name}/`))
    return { suffix: specifier.slice(name.length) };
}

function hasAnotherAlias(
  aliases: ReadonlyMap<string, unknown>,
  current: string,
  ...paths: string[]
) {
  for (const alias of aliases.keys()) {
    if (
      alias !== current &&
      paths.some((path) => matchWebpackAlias(alias, path))
    )
      return true;
  }
  return false;
}

function localAliasFile(
  files: ReturnType<typeof worktreeLookupFiles>,
  candidate: string,
  extensions: readonly string[],
) {
  const findFile = (base: string) =>
    [base, ...extensions.map((extension) => base + extension)].find((path) =>
      files.fileExists(path),
    );
  const file = findFile(candidate);
  if (file || !files.directoryExists(candidate)) return { file };
  // Package entry fields depend on the effective webpack target and dependency type.
  if (files.fileExists(join(candidate, "package.json"))) return;
  return { file: findFile(join(candidate, "index")) };
}

function packageMayOverrideFile(
  files: ReturnType<typeof worktreeLookupFiles>,
  root: string,
  path: string,
) {
  for (let directory = dirname(path); ; directory = dirname(directory)) {
    const manifest = join(directory, "package.json");
    if (files.fileExists(manifest)) {
      if (files.canonicalPath(manifest) !== manifest)
        throw new DependencyTypeFailure("scope");
      const content = files.readFile(manifest);
      if (content === undefined) throw new DependencyTypeFailure("changed");
      const metadata: unknown = JSON.parse(content.replace(/^\ufeff/, ""));
      return (
        typeof metadata === "object" &&
        metadata !== null &&
        "browser" in metadata &&
        typeof metadata.browser === "object" &&
        metadata.browser !== null &&
        Object.keys(metadata.browser).length > 0
      );
    }
    if (directory === root) return false;
  }
}

export function resolveWebpackImport(
  cwd: string,
  sourcePath: string,
  request: WebpackImportRequest | { specifier: string },
): WebpackAliasResult {
  try {
    validatePath(sourcePath);
    if (
      "source" in request &&
      Buffer.byteLength(request.source) > WEBPACK_SOURCE_MAX_BYTES
    )
      return { status: "limit" };
    const specifier =
      "specifier" in request
        ? request.specifier
        : selectedModule(sourcePath, request);
    if (!specifier || /^[./]|[\\\0?#!:]/.test(specifier))
      return { status: "selection" };
    if (specifier.split("/").some((part) => part === "." || part === ".."))
      return { status: "scope" };

    const root = resolve(cwd);
    const sourceFile = join(root, sourcePath);
    const files = worktreeLookupFiles(root);
    if (files.canonicalPath(sourceFile) !== sourceFile)
      return { status: "scope" };
    const source = files.readFile(sourceFile);
    if (source === undefined) return { status: "unreadable" };
    const sourceVersion = fileTextVersion(source);

    let configFile;
    for (
      let directory = dirname(sourceFile);
      ;
      directory = dirname(directory)
    ) {
      const candidates = configNames
        .map((name) => join(directory, name))
        .filter((path) => files.fileExists(path));
      if (candidates.length > 1) return { status: "ambiguous" };
      if (candidates.length || directory === root) {
        [configFile] = candidates;
        break;
      }
    }
    if (!configFile) return { status: "unconfigured" };
    if (files.canonicalPath(configFile) !== configFile)
      return { status: "scope" };
    const configSource = files.readFile(configFile);
    if (configSource === undefined) return { status: "changed" };
    const config = readWebpackConfig(configFile, configSource);
    if (!config) return { status: "configuration" };

    for (const [alias, targets] of config.aliases) {
      const match = matchWebpackAlias(alias, specifier);
      if (!match) continue;
      if ("source" in request && request.sourceVersion !== sourceVersion)
        return { status: "changed" };
      if (!targets || config.hasCustomResolution)
        return { status: "configuration" };
      for (const target of targets) {
        if (
          !target ||
          /[\\\0?#!]/.test(target) ||
          (!isAbsolute(target) && !/^\.\.?\//.test(target))
        )
          return { status: "configuration" };
        // enhanced-resolve は最初の * だけを展開し、後続の * はファイル名に残す。
        const replacement =
          "capture" in match
            ? target.replaceAll(/(?<=^[^*]*)\*/g, match.capture)
            : target + match.suffix;
        const candidate = resolve(dirname(sourceFile), replacement);
        if (hasAnotherAlias(config.aliases, alias, replacement, candidate))
          return { status: "configuration" };
        const local = localAliasFile(files, candidate, config.extensions);
        if (!local) return { status: "configuration" };
        const { file: path } = local;
        if (!path) continue;
        if (path !== candidate && hasAnotherAlias(config.aliases, alias, path))
          return { status: "configuration" };
        if (files.canonicalPath(path) !== path) return { status: "scope" };
        if (
          packageMayOverrideFile(files, root, sourceFile) ||
          packageMayOverrideFile(files, root, path)
        )
          return { status: "configuration" };
        const name = files.toRelative(path);
        if (!isTextEditorPath(name)) return { status: "unreadable" };
        const content = files.readFile(path);
        if (content === undefined) return { status: "changed" };
        files.verify();
        return {
          status: "found",
          specifier,
          configPath: files.toRelative(configFile),
          configVersion: fileTextVersion(configSource),
          sourceVersion,
          path: name,
          version: fileTextVersion(content),
        };
      }
      return { status: "unresolved" };
    }
    return { status: "unmatched" };
  } catch (error) {
    if (error instanceof DependencyTypeFailure) {
      if (
        error.status === "scope" ||
        error.status === "changed" ||
        error.status === "limit"
      )
        return { status: error.status };
    }
    return { status: "unreadable" };
  }
}
