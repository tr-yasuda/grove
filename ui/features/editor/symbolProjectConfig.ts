import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import {
  CONFIG_PROBE_LIMIT,
  type ReadSymbolFile,
  type SymbolReadReply,
  type SymbolConfigVersions,
} from "./symbolProjectProtocol.ts";

export class InvalidSymbolConfig extends Error {
  readonly path: string;

  constructor(path: string) {
    super(path);
    this.path = path;
  }
}

function directoryEntries(fileNames: Iterable<string>) {
  const directories = new Map<
    string,
    { files: string[]; directories: string[] }
  >();
  function entry(path: string) {
    let directory = directories.get(path);
    if (!directory) {
      directory = { files: [], directories: [] };
      directories.set(path, directory);
      const parent = ts.getDirectoryPath(path);
      if (parent !== path)
        entry(parent).directories.push(path.slice(path.lastIndexOf("/") + 1));
    }
    return directory;
  }

  for (const path of fileNames) {
    const directory = ts.getDirectoryPath(path);
    entry(directory).files.push(path.slice(path.lastIndexOf("/") + 1));
  }
  return directories;
}

export async function* symbolProjectConfigurations(
  sourceName: string,
  root: string,
  fileNames: ReadonlySet<string>,
  read: ReadSymbolFile,
  versions: SymbolConfigVersions,
  additionalConfigs: readonly string[] = [],
) {
  const withinWorktree = (path: string) =>
    path === root || path.startsWith(`${root}/`);
  const relative = (path: string) => path.slice(root.length + 1);
  const probes = new Map<string, SymbolReadReply>();
  async function probe(path: string) {
    const existing = probes.get(path);
    if (existing) return existing;
    const configPath = relative(path);
    if (
      !withinWorktree(path) ||
      (versions.size >= CONFIG_PROBE_LIMIT && !versions.has(configPath))
    )
      throw new InvalidSymbolConfig(configPath);
    const config = await read({ kind: "config", path: configPath });
    if (
      config.status === "unreadable" ||
      config.status === "tooLarge" ||
      (config.status === "file" && !config.version)
    )
      throw new InvalidSymbolConfig(configPath);
    probes.set(path, config);
    versions.set(
      configPath,
      config.status === "file" ? (config.version ?? null) : null,
    );
    return config;
  }

  const loaded = new Set<string>();
  const ancestors = new Set<string>();
  async function loadExtends(path: string) {
    if (ancestors.has(path)) throw new InvalidSymbolConfig(relative(path));
    if (loaded.has(path)) return;
    const file = await probe(path);
    if (file.status !== "file") throw new InvalidSymbolConfig(relative(path));
    const { config, error } = ts.parseConfigFileTextToJson(path, file.content);
    if (error) throw new InvalidSymbolConfig(relative(path));
    const inherits =
      config && typeof config === "object" && "extends" in config
        ? config.extends
        : undefined;
    const extendedPaths =
      inherits === undefined
        ? []
        : Array.isArray(inherits)
          ? inherits
          : [inherits];
    ancestors.add(path);
    for (const extended of extendedPaths) {
      if (typeof extended !== "string" || !/^\.\.?[\\/]/.test(extended))
        throw new InvalidSymbolConfig(relative(path));
      let base = ts.getNormalizedAbsolutePath(
        extended,
        ts.getDirectoryPath(path),
      );
      if (!withinWorktree(base) || base === root)
        throw new InvalidSymbolConfig(relative(path));
      if ((await probe(base)).status === "missing" && !base.endsWith(".json"))
        base += ".json";
      await loadExtends(base);
    }
    ancestors.delete(path);
    loaded.add(path);
  }

  let directoryIndex: ReturnType<typeof directoryEntries> | undefined;
  async function* configuredProject(configFile: string): AsyncGenerator<{
    configPath: string;
    parsed: NonNullable<ReturnType<typeof ts.getParsedCommandLineOfConfigFile>>;
  }> {
    if (visited.has(configFile)) return;
    visited.add(configFile);
    await loadExtends(configFile);
    const configPath = relative(configFile);
    const directories = (directoryIndex ??= directoryEntries(fileNames));
    const parsed = ts.getParsedCommandLineOfConfigFile(
      configFile,
      {},
      {
        getCurrentDirectory: () => root,
        useCaseSensitiveFileNames: true,
        readFile: (path) => {
          const config = probes.get(path);
          return config?.status === "file" ? config.content : undefined;
        },
        fileExists: (path) => probes.get(path)?.status === "file",
        readDirectory: (path, extensions, excludes, includes, depth) =>
          ts.matchFiles(
            path,
            extensions,
            excludes,
            includes,
            true,
            root,
            depth,
            (directory) =>
              directories.get(directory) ?? { files: [], directories: [] },
            (path) => path,
          ),
        onUnRecoverableConfigFileDiagnostic: () => {},
      },
    );
    // An existing project may currently have no input files. In that case
    // the current file is searched independently of the project.
    if (!parsed || parsed.errors.some(({ code }) => code !== 18003))
      throw new InvalidSymbolConfig(configPath);
    const pathsBase =
      parsed.options.baseUrl ??
      parsed.options.pathsBasePath ??
      ts.getDirectoryPath(configFile);
    if (typeof pathsBase !== "string" || !withinWorktree(pathsBase))
      throw new InvalidSymbolConfig(configPath);
    for (const targets of Object.values(parsed.options.paths ?? {})) {
      // An unavailable first target can otherwise send the editor to a later
      // local target while tsc would resolve a file outside the worktree.
      if (
        !Array.isArray(targets) ||
        targets.length === 0 ||
        targets.some(
          (target) =>
            typeof target !== "string" ||
            !withinWorktree(ts.getNormalizedAbsolutePath(target, pathsBase)),
        )
      )
        throw new InvalidSymbolConfig(configPath);
    }
    yield { configPath, parsed };
    for (const reference of parsed.projectReferences ?? []) {
      const target = ts.resolveProjectReferencePath(reference);
      if (!withinWorktree(target) || target === root)
        throw new InvalidSymbolConfig(configPath);
      yield* configuredProject(target);
    }
  }

  const visited = new Set<string>();
  for (
    let directory = ts.getDirectoryPath(sourceName);
    withinWorktree(directory);
    directory = ts.getDirectoryPath(directory)
  ) {
    const path = `${directory}/tsconfig.json`;
    if ((await probe(path)).status === "file") yield* configuredProject(path);
  }
  for (const path of additionalConfigs) {
    const configFile = `${root}/${path}`;
    if ((await probe(configFile)).status === "file")
      yield* configuredProject(configFile);
  }
}
