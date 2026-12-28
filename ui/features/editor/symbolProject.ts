import { libFileMap } from "monaco-editor/languages/features/typescript/lib/lib.js";
import {
  flattenDiagnosticMessageText,
  typescript as ts,
} from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import type { CompilerOptions } from "monaco-editor/languages/features/typescript/register.js";
import {
  completeJsxAttributes,
  jsxComponentNameOffset,
} from "./jsxAttributeCompletion.ts";
import { symbolRename } from "./symbolRename.ts";
import { isSymbolSource } from "./symbolSourcePath.ts";
import {
  InvalidSymbolConfig,
  symbolProjectConfigurations,
} from "./symbolProjectConfig.ts";
import {
  CONFIG_PROBE_LIMIT,
  PROJECT_DIAGNOSTIC_LIMIT,
  PROJECT_FILE_LIMIT,
  PROJECT_UTF16_LIMIT,
  type SymbolProjectRequest,
  type SymbolProjectResult,
  type ReadSymbolFile,
  type SymbolConfigVersions,
  type SymbolReadReply,
} from "./symbolProjectProtocol.ts";

export type RetainedDiagnosticProject = {
  analyze(
    text: string,
    read: ReadSymbolFile,
  ): Promise<SymbolProjectResult | undefined>;
  dispose(): void;
};

type ConfiguredProjectRequest =
  | Exclude<SymbolProjectRequest, { lookup: "jsxAttributes" }>
  | (Extract<SymbolProjectRequest, { lookup: "jsxAttributes" }> & {
      componentOffset: number;
    });

async function searchConfiguredSources(
  request: ConfiguredProjectRequest,
  configPath: string,
  root: string,
  files: ReadonlySet<string>,
  fileNames: string[],
  options: CompilerOptions,
  versions: SymbolConfigVersions,
  read: ReadSymbolFile,
  retain?: (project: RetainedDiagnosticProject) => void,
  selectedRename?: Extract<SymbolProjectResult, { status: "rename" }>,
): Promise<SymbolProjectResult | undefined> {
  const sourceName = `${root}/${request.path}`;
  const listedRoot = fileNames.includes(sourceName);
  const sourceVersions = new Map<string, string>();
  const missingSources = new Set<string>();
  const configVersions = () =>
    [...versions].map(([path, version]) => ({ path, version }));
  const dependencyVersions = () =>
    [...sourceVersions].map(([path, version]) => ({ path, version }));
  const limited = (
    included: boolean,
    untracked = false,
  ): SymbolProjectResult => ({
    status: included || listedRoot ? "tooLarge" : "membershipUnknown",
    path: configPath,
    versions: configVersions(),
    sources: untracked ? undefined : dependencyVersions(),
    missingSources:
      missingSources.size <= PROJECT_FILE_LIMIT
        ? [...missingSources]
        : undefined,
  });
  if (fileNames.length === 0) return undefined;
  if (!listedRoot && options.noResolve) {
    return selectedRename?.files.some(({ path }) =>
      fileNames.includes(`${root}/${path}`),
    )
      ? { status: "renameOutsideProject" }
      : undefined;
  }
  if (fileNames.length > PROJECT_FILE_LIMIT) return limited(false);

  const relative = (path: string) => path.slice(root.length + 1);
  const sources = new Map<string, string | null>([[sourceName, request.text]]);
  const packages = new Map<string, SymbolReadReply>();
  const pendingSources = new Set<string>();
  const pendingPackages = new Set<string>();
  const isPackage = (path: string) =>
    path.startsWith(`${root}/`) &&
    path.endsWith("/package.json") &&
    !relative(path).split("/").includes("node_modules");
  const packageContent = (path: string) => {
    const existing = packages.get(path);
    if (!existing) pendingPackages.add(path);
    return existing?.status === "file" ? existing.content : undefined;
  };
  const useStandardLibraries =
    request.lookup === "diagnostics" ||
    request.lookup === "jsxAttributes" ||
    request.lookup === "rename";
  const libraryDirectory = `${root}-stdlib/`;
  const readLibrary = (path: string) =>
    useStandardLibraries && path.startsWith(libraryDirectory)
      ? libFileMap[path.slice(libraryDirectory.length)]
      : undefined;
  const hasSource = (path: string) => {
    if (files.has(path)) return true;
    if (
      path.startsWith(`${root}/`) &&
      isSymbolSource(path) &&
      !relative(path).split("/").includes("node_modules") &&
      missingSources.size <= PROJECT_FILE_LIMIT
    )
      missingSources.add(relative(path));
    return false;
  };
  const readScript = (path: string) => {
    if (!hasSource(path)) return undefined;
    const loaded = sources.get(path);
    if (loaded === undefined) pendingSources.add(path);
    // A blocked source must still occupy its position in the resolution order.
    return loaded ?? "export {};";
  };

  let projectVersion = 0;
  let currentSourceVersion = 0;
  const host = {
    getCompilationSettings: () => options,
    getCurrentDirectory: () => root,
    getDefaultLibFileName: () =>
      libraryDirectory + ts.getDefaultLibFileName(options),
    getScriptFileNames: () => fileNames,
    getProjectVersion: () => String(projectVersion),
    getScriptVersion: (path: string) =>
      path === sourceName
        ? String(currentSourceVersion)
        : sources.has(path)
          ? "1"
          : "0",
    getScriptSnapshot: (path: string) => {
      const source = readLibrary(path) ?? readScript(path);
      return source === undefined
        ? undefined
        : ts.ScriptSnapshot.fromString(source);
    },
    fileExists: (path: string) =>
      isPackage(path)
        ? packageContent(path) !== undefined
        : readLibrary(path) !== undefined || hasSource(path),
    readFile: (path: string) =>
      isPackage(path)
        ? packageContent(path)
        : (readLibrary(path) ?? readScript(path)),
    useCaseSensitiveFileNames: () => true,
  };
  let service = ts.createLanguageService(host);
  let dependencyCharacters = 0;
  let unreadable = 0;
  let caseConflicts = 0;
  let untrackedFailure = false;
  async function analyze(
    text: string,
    read: ReadSymbolFile,
  ): Promise<SymbolProjectResult | undefined> {
    sources.set(sourceName, text);
    currentSourceVersion++;
    projectVersion++;
    if (text.length + dependencyCharacters > PROJECT_UTF16_LIMIT)
      return limited(true);
    while (true) {
      const program = service.getProgram();
      const included = Boolean(program?.getSourceFile(sourceName));
      if (missingSources.size > PROJECT_FILE_LIMIT)
        return limited(included, true);
      if (!pendingPackages.size && !pendingSources.size) {
        if (!included) {
          if (
            selectedRename?.files.some(({ path }) =>
              program?.getSourceFile(`${root}/${path}`),
            )
          )
            return { status: "renameOutsideProject" };
          return undefined;
        }
        if (
          request.lookup === "diagnostics" ||
          request.lookup === "jsxAttributes"
        ) {
          if (unreadable + caseConflicts > 0)
            return {
              status: "analysisFailed",
              versions: configVersions(),
              sources: untrackedFailure ? undefined : dependencyVersions(),
              missingSources: [...missingSources],
            };
          if (request.lookup === "jsxAttributes") {
            const completions = completeJsxAttributes(
              service,
              sourceName,
              text,
              request.offset,
              request.componentOffset,
            );
            if (missingSources.size > PROJECT_FILE_LIMIT)
              return limited(included, true);
            return {
              status: "jsxAttributes",
              versions: configVersions(),
              sources: dependencyVersions(),
              missingSources: [...missingSources],
              completions,
            };
          }
          const diagnostics = [
            ...service.getSyntacticDiagnostics(sourceName),
            ...service.getSemanticDiagnostics(sourceName),
            ...service.getSuggestionDiagnostics(sourceName),
          ].slice(0, PROJECT_DIAGNOSTIC_LIMIT);
          if (missingSources.size > PROJECT_FILE_LIMIT)
            return limited(included, true);
          return {
            status: "diagnostics",
            versions: configVersions(),
            sources: dependencyVersions(),
            missingSources: [...missingSources],
            diagnostics: diagnostics.map((diagnostic) => ({
              message: flattenDiagnosticMessageText(
                diagnostic.messageText,
                "\n",
              ),
              code: diagnostic.code,
              category: diagnostic.category,
              start: diagnostic.start,
              length: diagnostic.length,
              unnecessary: Boolean(diagnostic.reportsUnnecessary),
              deprecated: Boolean(diagnostic.reportsDeprecated),
            })),
          };
        }
        if (request.lookup === "rename") {
          if (
            unreadable ||
            caseConflicts ||
            request.conflictingPaths.has(request.path)
          )
            return { status: "renameUnavailable" };
          const rename = symbolRename(
            service,
            (edited) =>
              ts.createLanguageService({
                ...host,
                getScriptSnapshot: (path) => {
                  const replacement = edited.get(path);
                  return replacement === undefined
                    ? host.getScriptSnapshot(path)
                    : ts.ScriptSnapshot.fromString(replacement);
                },
              }),
            root,
            sourceName,
            sources,
            request,
          );
          if (missingSources.size > PROJECT_FILE_LIMIT)
            return limited(included, true);
          if (pendingSources.size || pendingPackages.size) continue;
          if (rename.status === "renameTooManyLocations")
            return limited(included);
          return rename.status === "rename"
            ? {
                ...rename,
                configPath,
                versions: configVersions(),
                sources: dependencyVersions().filter(({ path }) =>
                  program?.getSourceFile(`${root}/${path}`),
                ),
              }
            : rename;
        }
        const found =
          service.getDefinitionAtPosition(sourceName, request.offset) ?? [];
        const definitions = found.filter(
          ({ fileName, failedAliasResolution }) =>
            !failedAliasResolution && typeof sources.get(fileName) === "string",
        );
        const locations =
          request.lookup === "references" && definitions.length > 0
            ? (service.getReferencesAtPosition(sourceName, request.offset) ??
              [])
            : definitions;
        if (missingSources.size > PROJECT_FILE_LIMIT)
          return limited(included, true);
        return {
          status: "complete",
          configPath,
          missingSources: [...missingSources],
          versions: configVersions(),
          locations: locations.flatMap(({ fileName, textSpan }) =>
            typeof sources.get(fileName) === "string"
              ? [{ fileName: relative(fileName), textSpan }]
              : [],
          ),
          unreadable,
          caseConflicts,
        };
      }

      if (pendingPackages.size) {
        for (const file of pendingPackages) {
          const path = relative(file);
          if (versions.size >= CONFIG_PROBE_LIMIT && !versions.has(path))
            return limited(included);
          const response = await read({ kind: "package", path });
          if (
            response.status === "unreadable" ||
            response.status === "tooLarge" ||
            (response.status === "file" && !response.version)
          )
            return { status: "invalidConfig", path };
          if (response.status === "file") {
            const { config: manifest, error } = ts.parseConfigFileTextToJson(
              file,
              response.content,
            );
            if (error) return { status: "invalidConfig", path };
            if (manifest && typeof manifest === "object") {
              for (const field of ["typings", "types", "main"] as const) {
                const target: unknown = Reflect.get(manifest, field);
                if (typeof target !== "string" || !target) continue;
                const absolute = ts.getNormalizedAbsolutePath(
                  target,
                  ts.getDirectoryPath(file),
                );
                if (absolute !== root && !absolute.startsWith(`${root}/`))
                  return { status: "outsideWorktree", path };
              }
            }
          }
          versions.set(
            path,
            response.status === "file" ? (response.version ?? null) : null,
          );
          packages.set(file, response);
        }
        pendingPackages.clear();
        pendingSources.clear();
        // TS caches the module format and resolved package scope on source files.
        service.dispose();
        service = ts.createLanguageService(host);
        continue;
      }

      if (sources.size + pendingSources.size > PROJECT_FILE_LIMIT)
        return limited(included);
      for (const file of pendingSources) {
        const path = relative(file);
        const conflict = request.conflictingPaths.has(path);
        const source = conflict
          ? undefined
          : await read({ kind: "source", path });
        const version =
          source && source.status !== "missing" ? source.version : undefined;
        if (version) sourceVersions.set(path, version);
        if (source?.status === "tooLarge") return limited(included, !version);
        if (conflict) caseConflicts++;
        else if (source?.status !== "file") {
          unreadable++;
          if (!version) untrackedFailure = true;
        }
        const content = source?.status === "file" ? source.content : null;
        dependencyCharacters += content?.length ?? 0;
        if (text.length + dependencyCharacters > PROJECT_UTF16_LIMIT)
          return limited(included);
        sources.set(file, content);
      }
      pendingSources.clear();
      projectVersion++;
    }
  }

  let retained = false;
  try {
    const result = await analyze(request.text, read);
    if (result?.status === "diagnostics" && retain) {
      retain({ analyze, dispose: () => service.dispose() });
      retained = true;
    }
    return result;
  } finally {
    if (!retained) service.dispose();
  }
}

async function lookupConfiguredProject(
  request: ConfiguredProjectRequest,
  read: ReadSymbolFile,
  retain?: (project: RetainedDiagnosticProject) => void,
): Promise<SymbolProjectResult> {
  const root = `/grove-worktree-${crypto.randomUUID()}`;
  const sourceName = `${root}/${request.path}`;
  const files = new Set(
    request.files
      .filter(
        (path) =>
          isSymbolSource(path) && !path.split("/").includes("node_modules"),
      )
      .map((path) => `${root}/${path}`),
  );
  files.add(sourceName);
  const versions: SymbolConfigVersions = new Map();
  const renameSources = new Map<string, SymbolReadReply>();
  let renameUnits = request.text.length;
  const readProjectFile: ReadSymbolFile =
    request.lookup !== "rename"
      ? read
      : async (file) => {
          if (file.kind !== "source") return read(file);
          const cached = renameSources.get(file.path);
          if (cached) return cached;
          if (renameSources.size >= PROJECT_FILE_LIMIT - 1)
            return { status: "tooLarge" };
          const result = await read(file);
          if (result.status === "file") renameUnits += result.content.length;
          if (renameUnits > PROJECT_UTF16_LIMIT) return { status: "tooLarge" };
          renameSources.set(file.path, result);
          return result;
        };
  let primary: Extract<SymbolProjectResult, { status: "rename" }> | undefined;
  let primaryOptions: CompilerOptions | undefined;
  try {
    for await (const { configPath, parsed } of symbolProjectConfigurations(
      sourceName,
      root,
      files,
      read,
      versions,
      request.lookup === "rename" ? request.configPaths : [],
    )) {
      if (
        request.lookup === "rename" &&
        parsed.fileNames.some((file) => !files.has(file))
      )
        return { status: "renameUnavailable" };
      const result = await searchConfiguredSources(
        request,
        configPath,
        root,
        files,
        parsed.fileNames.filter((file) => files.has(file)),
        {
          ...parsed.options,
          noLib:
            request.lookup === "definition" || request.lookup === "references"
              ? true
              : parsed.options.noLib,
        },
        versions,
        readProjectFile,
        retain,
        primary,
      );
      if (!result) continue;
      if (
        request.lookup !== "rename" ||
        (!primary && result.status !== "rename")
      )
        return result;
      if (result.status === "rename" && !primary) {
        primary = result;
        primaryOptions = parsed.options;
        continue;
      }
      if (
        result.status !== "rename" ||
        !primary ||
        !sameEditsInSharedSources(request.path, primary, result)
      )
        return { status: "renameOutsideProject" };
    }
  } catch (error) {
    if (error instanceof InvalidSymbolConfig)
      return { status: "invalidConfig", path: error.path };
    throw error;
  }
  const configVersions = () =>
    [...versions].map(([path, version]) => ({ path, version }));
  if (request.lookup === "rename" && primary && primaryOptions) {
    const unexamined = [...files].some(
      (file) =>
        file !== sourceName && !renameSources.has(file.slice(root.length + 1)),
    );
    if (unexamined) {
      // An excluded script can still import an exported name without its own tsconfig.
      const result = await searchConfiguredSources(
        request,
        primary.configPath,
        root,
        files,
        [...files],
        { ...primaryOptions, allowJs: true },
        versions,
        readProjectFile,
      );
      if (
        result?.status !== "rename" ||
        !sameEditsInSharedSources(request.path, primary, result)
      )
        return { status: "renameOutsideProject" };
    }
    const sources = [{ path: request.path, version: request.sourceVersion }];
    for (const [path, file] of renameSources) {
      if (file.status !== "file" || !file.version)
        return { status: "renameUnavailable" };
      sources.push({ path, version: file.version });
    }
    return { ...primary, versions: configVersions(), sources };
  }
  return { status: "unconfigured", versions: configVersions() };
}

function sameEditsInSharedSources(
  sourcePath: string,
  selected: Extract<SymbolProjectResult, { status: "rename" }>,
  other: Extract<SymbolProjectResult, { status: "rename" }>,
) {
  const checked = new Set([
    sourcePath,
    ...other.sources.map(({ path }) => path),
  ]);
  const expected = new Set(
    selected.files
      .filter(({ path }) => checked.has(path))
      .flatMap(({ path, edits }) =>
        edits.map(({ start, before, after }) =>
          JSON.stringify([path, start, before, after]),
        ),
      ),
  );
  return (
    other.files.every(({ path, edits }) =>
      edits.every(({ start, before, after }) =>
        expected.delete(JSON.stringify([path, start, before, after])),
      ),
    ) && expected.size === 0
  );
}

export async function lookupSymbolProject(
  request: SymbolProjectRequest,
  read: ReadSymbolFile,
  retain?: (project: RetainedDiagnosticProject) => void,
): Promise<SymbolProjectResult> {
  if (request.lookup !== "jsxAttributes")
    return lookupConfiguredProject(request, read, retain);

  const componentOffset = jsxComponentNameOffset(
    request.path,
    request.text,
    request.offset,
  );
  if (componentOffset === undefined)
    return {
      status: "jsxAttributes",
      versions: [],
      sources: [],
      missingSources: [],
      completions: [],
    };

  return lookupConfiguredProject({ ...request, componentOffset }, read, retain);
}
