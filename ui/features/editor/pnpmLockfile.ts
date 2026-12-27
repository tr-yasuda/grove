import { isMap, isScalar, parseAllDocuments, type YAMLMap } from "yaml";
import {
  MAX_PNPM_LOCKFILE_CODE_UNITS,
  MAX_PNPM_PATH_RESULT_CODE_UNITS,
  MAX_PNPM_PATH_RESULTS,
  MAX_PNPM_WORKSPACE_PROJECTS,
  type PnpmDependencyKind,
  type PnpmLockfileError,
  type PnpmPathsResult,
  type PnpmPathStep,
} from "./pnpmPathsProtocol.ts";

const MAX_PATH_DEPTH = 64;
const MAX_EXAMINED_PATH_EDGES = 50_000;

const dependencyGroups = [
  { key: "dependencies", kind: "runtime" },
  { key: "devDependencies", kind: "development" },
  { key: "optionalDependencies", kind: "optional" },
] as const satisfies readonly { key: string; kind: PnpmDependencyKind }[];

type PnpmLockfile = {
  importers: Map<string, YAMLMap>;
  snapshots: Map<string, YAMLMap>;
  workspaceLinks: Map<string, string | null>;
  catalogs?: YAMLMap;
  excludedLinks: boolean;
  legacyPlatformVariants: boolean;
};
type Source = {
  id: string;
  entry: YAMLMap;
  directory?: string;
};
type ResolvedDependency = {
  source?: Source;
  name: string;
  step: PnpmPathStep;
};
type PathEdge = { destination?: string; matches: boolean; step: PnpmPathStep };
type DependencyReference = {
  name: string;
  version: string;
  specifier?: string;
  kind: PnpmDependencyKind;
};

function scalarString(node: unknown): string | undefined {
  const value = isScalar(node) ? node.value : node;
  return typeof value === "string" && value ? value : undefined;
}

function indexMap(node: unknown) {
  if (!isMap(node)) return undefined;
  const index = new Map<string, YAMLMap>();
  for (const { key, value } of node.items) {
    const name = scalarString(key);
    if (name === undefined || !isMap(value)) return undefined;
    index.set(name, value);
  }
  return index;
}

export function readPnpmLockfile(
  text: string,
): { lockfile: PnpmLockfile } | { error: PnpmLockfileError } {
  if (text.length > MAX_PNPM_LOCKFILE_CODE_UNITS) return { error: "size" };

  const documents = parseAllDocuments(text, { prettyErrors: false });
  const document = documents.at(-1);
  if (!document || documents.some((entry) => entry.errors.length > 0))
    return { error: "yaml" };
  if (document.get("lockfileVersion") !== "9.0") return { error: "format" };

  // With pnpm's boot document, the importer "." appears in both documents.
  const importers = indexMap(document.get("importers"));
  const snapshotsNode = document.get("snapshots");
  const snapshots =
    snapshotsNode === undefined
      ? new Map<string, YAMLMap>()
      : indexMap(snapshotsNode);
  const root = importers?.get(".");
  if (
    !importers?.size ||
    !snapshots ||
    root?.has("configDependencies") ||
    root?.has("packageManagerDependencies")
  )
    return { error: "format" };
  if (importers.size > MAX_PNPM_WORKSPACE_PROJECTS)
    return { error: "project-limit" };
  const settings = document.get("settings");
  const catalogs = document.get("catalogs");
  const excludedLinks =
    isMap(settings) && settings.get("excludeLinksFromLockfile") === true;
  return {
    lockfile: {
      importers,
      snapshots,
      workspaceLinks: workspaceLinks(importers),
      catalogs: isMap(catalogs) ? catalogs : undefined,
      excludedLinks,
      legacyPlatformVariants: hasLegacyPlatformVariants(
        document.get("packages"),
        snapshots,
      ),
    },
  };
}

function hasLegacyPlatformVariants(
  packages: unknown,
  snapshots: Map<string, YAMLMap>,
) {
  if (isMap(packages)) {
    for (const { value } of packages.items) {
      const resolution = isMap(value) ? value.get("resolution") : undefined;
      if (isMap(resolution) && resolution.has("variants")) return true;
    }
  }
  // v9 wrote variant keys after a registry version. File paths and URLs can
  // contain the same directory name without referring to a platform variant.
  for (const key of snapshots.keys()) {
    const separator = key.indexOf("@", 1);
    if (separator < 1) continue;
    const version = key.slice(separator + 1);
    if (
      !version.startsWith("file:") &&
      /^(?:[^:/()]+:)?\d+\.\d+\.\d+[^/():]*\/variants\//.test(version)
    )
      return true;
  }
  return false;
}

function linkedProject(directory: string, relative: string) {
  if (
    !relative ||
    relative.startsWith("/") ||
    relative.startsWith("<root>/") ||
    /^[A-Z]:/i.test(relative)
  )
    return undefined;
  const segments = directory === "." ? [] : directory.split("/");
  for (const segment of relative.split("/")) {
    if (segment === "..") {
      if (!segments.length) return undefined;
      segments.pop();
    } else if (segment && segment !== ".") {
      segments.push(segment);
    }
  }
  return segments.join("/") || ".";
}

function workspaceLinks(importers: Map<string, YAMLMap>) {
  const links = new Map<string, string | null>();
  for (const directory of importers.keys()) links.set(directory, directory);
  for (const [directory, importer] of importers) {
    if (importer.get("linkDirectory") === false) continue;
    const published = scalarString(importer.get("publishDirectory"));
    if (!published) continue;
    const target = linkedProject(directory, published);
    if (target === undefined) continue;
    const existing = links.get(target);
    links.set(
      target,
      existing === undefined || existing === directory ? directory : null,
    );
  }
  return links;
}

function linkedPackageName(
  lockfile: PnpmLockfile,
  declaredName: string,
  specifier = "",
) {
  if (specifier.startsWith("catalog:")) {
    const catalog = lockfile.catalogs?.get(
      specifier.slice("catalog:".length) || "default",
    );
    const entry = isMap(catalog) ? catalog.get(declaredName) : undefined;
    specifier = (isMap(entry) && scalarString(entry.get("specifier"))) || "";
  }
  return (
    /^(?:workspace|npm):((?:@[\w.~+-]+\/)?[\w~+-][\w.~+-]*)@.+$/.exec(
      specifier,
    )?.[1] ?? declaredName
  );
}

function resolveDependency(
  lockfile: PnpmLockfile,
  source: Source,
  dependency: DependencyReference,
): ResolvedDependency | undefined {
  const { name: declaredName, version, specifier, kind } = dependency;
  if (version.startsWith("link:")) {
    const linkPath = version.slice("link:".length);
    if (!linkPath) return undefined;
    const target = linkedProject(source.directory ?? ".", linkPath);
    const directory =
      target === undefined ? undefined : lockfile.workspaceLinks.get(target);
    const name = linkedPackageName(lockfile, declaredName, specifier);
    const entry = directory ? lockfile.importers.get(directory) : undefined;
    return {
      source:
        directory && entry
          ? { id: `project:${directory}`, entry, directory }
          : undefined,
      name,
      step: {
        resolved: name,
        linkPath: target ?? linkPath,
        kind,
        ...(declaredName === name ? {} : { alias: declaredName }),
      },
    };
  }

  // An @ after a scheme separator or peer group belongs to the reference value.
  const key =
    version.startsWith("@") || /^[^(:]+@/.test(version)
      ? version
      : `${declaredName}@${version}`;
  const entry = lockfile.snapshots.get(key);
  const nameEnd = key.indexOf("@", 1);
  if (!entry || nameEnd < 1) return undefined;
  const name = key.slice(0, nameEnd);
  return {
    source: { id: `snapshot:${key}`, entry },
    name,
    step: {
      resolved: key,
      kind,
      ...(declaredName === name ? {} : { alias: declaredName }),
    },
  };
}

function matchingGraph(lockfile: PnpmLockfile, root: Source, query: string) {
  const packageName = query.trim();
  const sources: Source[] = [root];
  const discovered = new Set([root.id]);
  const outgoing = new Map<string, PathEdge[]>();
  const incoming = new Map<string, Set<string>>();
  const canReachMatch = new Set<string>();
  let unresolved = 0;

  for (const source of sources) {
    const edges: PathEdge[] = [];
    outgoing.set(source.id, edges);
    for (const { key, kind } of dependencyGroups) {
      // The selected project can load its own development dependencies. A
      // project reached through a workspace link only contributes runtime edges.
      if (source !== root && kind === "development") continue;
      if (!source.entry.has(key)) continue;
      const dependencies = source.entry.get(key);
      if (!isMap(dependencies)) {
        unresolved++;
        continue;
      }
      for (const { key: name, value } of dependencies.items) {
        const dependency = scalarString(name);
        const importerEntry =
          source.directory !== undefined && isMap(value) ? value : undefined;
        const version = scalarString(
          source.directory === undefined
            ? value
            : importerEntry?.get("version"),
        );
        const specifier = scalarString(importerEntry?.get("specifier"));
        const target =
          dependency && version
            ? resolveDependency(lockfile, source, {
                name: dependency,
                version,
                specifier,
                kind,
              })
            : undefined;
        if (!target) {
          unresolved++;
          continue;
        }
        const destination = target.source?.id;
        const matches =
          target.name === packageName ||
          target.step.alias === packageName ||
          target.step.resolved === query;
        edges.push({ destination, matches, step: target.step });
        if (matches) canReachMatch.add(source.id);
        if (!target.source || destination === undefined) {
          unresolved++;
          continue;
        }
        const parents = incoming.get(destination) ?? new Set<string>();
        parents.add(source.id);
        incoming.set(destination, parents);
        if (!discovered.has(destination)) {
          discovered.add(destination);
          sources.push(target.source);
        }
      }
    }
  }

  // A workspace can have many alternate paths through subgraphs that contain
  // no matching edges. Following parents once lets the path search skip them.
  const sourcesReachingMatch = [...canReachMatch];
  for (const source of sourcesReachingMatch) {
    for (const parent of incoming.get(source) ?? []) {
      if (!canReachMatch.has(parent)) {
        canReachMatch.add(parent);
        sourcesReachingMatch.push(parent);
      }
    }
  }
  return { outgoing, canReachMatch, unresolved };
}

export function pnpmPaths(
  lockfile: PnpmLockfile,
  project: string,
  packageName: string,
): PnpmPathsResult | undefined {
  const importer = lockfile.importers.get(project);
  if (!importer) return undefined;

  const root = {
    id: `project:${project}`,
    entry: importer,
    directory: project,
  };
  const { outgoing, canReachMatch, unresolved } = matchingGraph(
    lockfile,
    root,
    packageName,
  );
  const result: PnpmPathsResult = {
    paths: [],
    unresolved,
    limited: false,
    excludedLinks: lockfile.excludedLinks,
    legacyPlatformVariants: lockfile.legacyPlatformVariants,
  };
  const ancestors = new Set([root.id]);
  const path: PnpmPathStep[] = [];
  let examinedEdges = 0;
  let resultCodeUnits = 0;
  let stopped = false;

  function visit(source: string, pathCodeUnits: number) {
    for (const edge of outgoing.get(source) ?? []) {
      if (stopped) return;
      examinedEdges++;
      if (examinedEdges > MAX_EXAMINED_PATH_EDGES) {
        result.limited = true;
        stopped = true;
        return;
      }
      const { destination } = edge;
      const visitChildren =
        destination !== undefined &&
        !ancestors.has(destination) &&
        canReachMatch.has(destination);
      if (!edge.matches && !visitChildren) continue;
      const { alias, resolved, linkPath } = edge.step;
      const nextCodeUnits =
        pathCodeUnits +
        (alias?.length ?? 0) +
        resolved.length +
        (linkPath?.length ?? 0);
      if (
        edge.matches &&
        (result.paths.length === MAX_PNPM_PATH_RESULTS ||
          resultCodeUnits + nextCodeUnits > MAX_PNPM_PATH_RESULT_CODE_UNITS)
      ) {
        result.limited = true;
        stopped = true;
        return;
      }
      path.push(edge.step);
      if (edge.matches) {
        resultCodeUnits += nextCodeUnits;
        result.paths.push([...path]);
      }
      if (visitChildren) {
        if (path.length === MAX_PATH_DEPTH) {
          result.limited = true;
        } else {
          ancestors.add(destination);
          visit(destination, nextCodeUnits);
          ancestors.delete(destination);
        }
      }
      path.pop();
    }
  }
  if (canReachMatch.has(root.id)) visit(root.id, 0);
  return result;
}
