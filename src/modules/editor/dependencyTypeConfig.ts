import { dirname, join } from "node:path";
import { typescript as ts } from "monaco-editor/languages/features/typescript/lib/typescriptServices.js";
import {
  DependencyTypeFailure,
  type dependencyTypeFiles,
} from "./dependencyTypeFiles.ts";

const MAX_CONFIGS = 64;

function sourceCandidates(name: string) {
  for (const group of ts.getSupportedExtensions({ allowJs: true })) {
    const extension = group.findLast((candidate) => name.endsWith(candidate));
    if (extension) {
      const stem = name.slice(0, -extension.length);
      return group
        .slice(0, group.indexOf(extension) + 1)
        .map((candidate) => stem + candidate);
    }
  }
  return [name];
}

export function dependencyTypeConfig(
  root: string,
  source: string,
  host: ReturnType<typeof dependencyTypeFiles>,
) {
  const seen = new Set<string>();
  const directoryEntries = new Map<
    string,
    { files: string[]; directories: string[] }
  >();
  for (let path = source; path !== root;) {
    const parent = dirname(path);
    const name = path.slice(parent.length + 1);
    directoryEntries.set(
      parent,
      path === source
        ? { files: sourceCandidates(name), directories: [] }
        : { files: [], directories: [name] },
    );
    path = parent;
  }

  function matchingConfig(config: string):
    | {
        options: NonNullable<
          ReturnType<typeof ts.getParsedCommandLineOfConfigFile>
        >["options"];
        configPath: string;
      }
    | undefined {
    if (seen.has(config)) return;
    if (seen.size >= MAX_CONFIGS) throw new DependencyTypeFailure("limit");
    const configPath = host.toRelative(config);
    seen.add(config);
    const content = host.readFile(config);
    if (
      content === undefined ||
      ts.parseConfigFileTextToJson(config, content).error
    )
      throw new DependencyTypeFailure("configuration");
    const parsed = ts.getParsedCommandLineOfConfigFile(
      config,
      {},
      {
        ...host,
        readDirectory: (path, extensions, excludes, includes, depth) => {
          host.toRelative(path);
          return ts
            .matchFiles(
              path,
              extensions,
              excludes,
              includes,
              true,
              root,
              depth,
              (directory) =>
                directoryEntries.get(directory) ?? {
                  files: [],
                  directories: [],
                },
              (directory) => directory,
            )
            .filter(
              (candidate) => candidate === source || host.fileExists(candidate),
            );
        },
        onUnRecoverableConfigFileDiagnostic: () => {},
      },
    );
    if (!parsed || parsed.errors.some(({ code }) => code !== 18003))
      throw new DependencyTypeFailure("configuration");
    if (parsed.fileNames.includes(source))
      return { options: parsed.options, configPath };
    for (const reference of parsed.projectReferences ?? []) {
      const matching = matchingConfig(
        ts.resolveProjectReferencePath(reference),
      );
      if (matching) return matching;
    }
  }

  for (let directory = dirname(source); ; directory = dirname(directory)) {
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const config = join(directory, name);
      if (!host.fileExists(config)) continue;
      const matching = matchingConfig(config);
      if (matching) return matching;
    }
    if (directory === root) break;
  }
  return undefined;
}
