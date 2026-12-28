import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import { validatePath } from "../git/validation.ts";
import {
  DEPENDENCY_SOURCE_MAX_BYTES,
  type DependencyTypeRequest,
  type DependencyTypeResult,
} from "./dependencyTypeContract.ts";
import { dependencyTypeConfig } from "./dependencyTypeConfig.ts";
import {
  dependencyTypeFiles,
  DependencyTypeFailure,
} from "./dependencyTypeFiles.ts";

const sourceName = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const declarationName = /\.d\.[cm]?ts$/i;

function selectedSpecifier(
  file: ReturnType<typeof ts.createSourceFile>,
  offset: number,
) {
  const token = ts.getTokenAtPosition(file, offset);
  if (
    !ts.isStringLiteralLike(token) ||
    offset < token.getStart(file) ||
    offset >= token.getEnd()
  )
    return;
  const { parent } = token;
  if (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isJSDocImportTag(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent))
  )
    return token;
  if (ts.isImportCall(parent) || ts.isRequireCall(parent, true))
    return parent.arguments[0] === token ? token : undefined;
}

function inside(directory: string, file: string) {
  const location = relative(directory, file);
  return (
    location !== ".." &&
    !location.startsWith(`..${sep}`) &&
    !isAbsolute(location)
  );
}

function dependencyPackageRoot(
  root: string,
  logicalFile: string,
  typeRoots: readonly string[] | undefined,
) {
  const parts = relative(root, logicalFile).split(sep);
  const nodeModules = parts.lastIndexOf("node_modules");
  const containers =
    nodeModules >= 0
      ? [join(root, ...parts.slice(0, nodeModules + 1)), ...(typeRoots ?? [])]
      : (typeRoots ?? []);
  for (const container of containers) {
    if (!inside(container, logicalFile)) continue;
    const packagePath = relative(container, logicalFile).split(sep);
    const nameLength = packagePath[0]?.startsWith("@") ? 2 : 1;
    if (packagePath.length > nameLength)
      return join(container, ...packagePath.slice(0, nameLength));
  }
}

function providerManifest(
  host: ReturnType<typeof dependencyTypeFiles>,
  physicalPackage: string,
  manifest: string,
) {
  if (!inside(physicalPackage, host.canonicalPath(manifest))) return;
  const content = host.readFile(manifest);
  if (content === undefined) return;
  const { config } = ts.parseConfigFileTextToJson(manifest, content);
  if (
    config &&
    typeof config === "object" &&
    "name" in config &&
    typeof config.name === "string" &&
    "version" in config &&
    typeof config.version === "string"
  )
    return { name: config.name, version: config.version };
}

function confirmedProvider(
  host: ReturnType<typeof dependencyTypeFiles>,
  logicalPackage: string,
  physicalPackage: string,
  logicalFile: string,
  identity: { name: string; version: string; subModuleName: string },
  manifests: readonly string[],
) {
  for (const manifest of manifests) {
    const directory = dirname(manifest);
    if (
      !inside(logicalPackage, directory) ||
      resolve(directory, identity.subModuleName) !== resolve(logicalFile)
    )
      continue;
    const provider = providerManifest(host, physicalPackage, manifest);
    if (
      provider?.name === identity.name &&
      provider.version === identity.version
    )
      return provider;
  }
}

export function inspectDependencyType(
  cwd: string,
  path: string,
  { source, offset }: DependencyTypeRequest,
): DependencyTypeResult {
  try {
    validatePath(path);
    if (
      !sourceName.test(path) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= source.length
    )
      return { status: "selection" };
    if (Buffer.byteLength(source, "utf8") > DEPENDENCY_SOURCE_MAX_BYTES)
      return { status: "limit" };
    const root = resolve(cwd);
    const filePath = join(root, path);
    const file = ts.createSourceFile(
      filePath,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    const specifier = selectedSpecifier(file, offset);
    if (!specifier?.text || specifier.text.includes("\0"))
      return { status: "selection" };
    if (
      specifier.text.startsWith(".") ||
      specifier.text.startsWith("/") ||
      specifier.text.includes("\\")
    )
      return { status: "local" };
    const host = dependencyTypeFiles(root);
    if (!host.fileExists(filePath) || host.canonicalPath(filePath) !== filePath)
      return { status: "unreadable" };
    const config = dependencyTypeConfig(root, filePath, host);
    const options = config?.options ?? {
      module: ts.ModuleKind.NodeNext,
      allowJs: true,
    };
    file.impliedNodeFormat = ts.getImpliedNodeFormatForFile(
      filePath,
      undefined,
      host,
      options,
    );
    const mode = ts.getModeForUsageLocation(file, specifier, options);
    const { resolvedModule, affectingLocations } = ts.resolveModuleName(
      specifier.text,
      filePath,
      options,
      host,
      undefined,
      undefined,
      mode,
    );
    if (!resolvedModule) return { status: "unresolved" };
    const declarationPath = host.toRelative(resolvedModule.resolvedFileName);
    const logicalFile =
      resolvedModule.originalPath ?? resolvedModule.resolvedFileName;
    const logicalPackage = dependencyPackageRoot(
      root,
      logicalFile,
      resolvedModule.isExternalLibraryImport
        ? config?.options.typeRoots
        : undefined,
    );
    if (!logicalPackage)
      return {
        status: resolvedModule.isExternalLibraryImport
          ? "packageBoundary"
          : "local",
      };
    if (!declarationName.test(declarationPath))
      return { status: "noDeclaration" };
    const physicalPackage = host.canonicalPath(logicalPackage);
    if (
      !inside(
        physicalPackage,
        host.canonicalPath(resolvedModule.resolvedFileName),
      )
    )
      return { status: "packageBoundary" };
    const { packageId } = resolvedModule;
    const provider = packageId
      ? confirmedProvider(
          host,
          logicalPackage,
          physicalPackage,
          logicalFile,
          packageId,
          affectingLocations ?? [],
        )
      : providerManifest(
          host,
          physicalPackage,
          join(logicalPackage, "package.json"),
        );
    if (packageId && !provider) return { status: "packageBoundary" };
    const content = host.readFile(resolvedModule.resolvedFileName);
    if (content === undefined) return { status: "changed" };
    host.verify();
    return {
      status: "found",
      specifier: specifier.text,
      compilerVersion: ts.version,
      configPath: config?.configPath,
      mode:
        mode === ts.ModuleKind.ESNext
          ? "import"
          : mode === ts.ModuleKind.CommonJS
            ? "require"
            : undefined,
      declarationPath,
      provider,
      content,
    };
  } catch (error) {
    return {
      status:
        error instanceof DependencyTypeFailure ? error.status : "unreadable",
    };
  }
}
