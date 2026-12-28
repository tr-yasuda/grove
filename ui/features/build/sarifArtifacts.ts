import type { SarifSourceRevision } from "../../../src/modules/build/sarifSource.ts";
import { sarifObject } from "./sarifValues.ts";

type ArtifactUri = {
  path: string;
  base?: string;
  absolute: boolean;
  directory: boolean;
};
type Repository = {
  root?: ArtifactUri;
  repositoryUri?: string;
  revision?: string;
  implicitRoot: boolean;
};
type Source = { path: string; revision?: SarifSourceRevision };
export type SarifArtifact = { path: string; source?: Source };
const MAX_URI_LENGTH = 4096;
const MAX_BASE_CHAIN = 16;

function uriKey({ absolute, base, path }: ArtifactUri) {
  return JSON.stringify([absolute, base, path]);
}

function supportedEncoding(encoding: unknown) {
  return (
    encoding === undefined ||
    (typeof encoding === "string" && /^utf-?8$/i.test(encoding))
  );
}

function parseUri(uri: string): ArtifactUri | undefined {
  if (!uri || uri.length > MAX_URI_LENGTH || /[?#\s\\]/.test(uri)) return;
  const local = /^file:\/\/(?:localhost)?(?=\/)/i.exec(uri);
  const absolute = !!local;
  const rest = local ? uri.slice(local[0].length + 1) : uri;
  let directory = rest.endsWith("/") || (absolute && !rest);
  const parts = (directory ? rest.replace(/\/$/, "") : rest).split("/");
  try {
    const decoded = [];
    for (const [index, encoded] of parts.entries()) {
      const part = decodeURIComponent(encoded);
      if (part === ".") {
        if (index === parts.length - 1) directory = true;
        continue;
      }
      if (absolute && parts.length === 1 && !part) continue;
      const drive = absolute && index === 0 && /^[a-z]:$/i.test(part);
      if (
        !part ||
        part === ".." ||
        /^\.git$/i.test(part) ||
        part.includes("/") ||
        part.includes("\\") ||
        [...part].some(
          (character) => character < " " || character === "\u007f",
        ) ||
        (!drive && part.includes(":"))
      )
        return;
      decoded.push(part);
    }
    return { path: decoded.join("/"), absolute, directory };
  } catch {
    return;
  }
}

function resolveUri(
  location: unknown,
  bases: Record<string, unknown>,
  visited = new Set<string>(),
): ArtifactUri | undefined {
  const { uri, uriBaseId } = sarifObject(location);
  if (typeof uri !== "string") return;
  const parsed = parseUri(uri);
  if (!parsed || uriBaseId === undefined) return parsed;
  if (
    parsed.absolute ||
    typeof uriBaseId !== "string" ||
    !uriBaseId ||
    visited.has(uriBaseId) ||
    visited.size >= MAX_BASE_CHAIN
  )
    return;
  if (!Object.hasOwn(bases, uriBaseId)) return { ...parsed, base: uriBaseId };
  visited.add(uriBaseId);
  const baseLocation = sarifObject(bases[uriBaseId]);
  if (baseLocation.uri === undefined && baseLocation.uriBaseId === undefined)
    return { ...parsed, base: uriBaseId };
  const parent = resolveUri(baseLocation, bases, visited);
  if (!parent?.directory) return;
  const path = [parent.path, parsed.path].filter(Boolean).join("/");
  if (path.length > MAX_URI_LENGTH) return;
  return { ...parsed, path, absolute: parent.absolute, base: parent.base };
}

function resolveArtifact(
  location: Record<string, unknown>,
  artifacts: unknown[],
  bases: Record<string, unknown>,
) {
  const direct = resolveUri(location, bases);
  const { index } = location;
  if (index === undefined || index === -1)
    return direct && { uri: direct, encoding: undefined };
  if (
    typeof index !== "number" ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= artifacts.length
  )
    return;
  const artifact = sarifObject(artifacts[index]);
  const indexedLocation = sarifObject(artifact.location);
  if (
    (artifact.parentIndex !== undefined && artifact.parentIndex !== -1) ||
    (indexedLocation.index !== undefined &&
      indexedLocation.index !== -1 &&
      indexedLocation.index !== index)
  )
    return;
  const indexed = resolveUri(indexedLocation, bases);
  if (!indexed) return;
  if (location.uri === undefined && location.uriBaseId === undefined)
    return { uri: indexed, encoding: artifact.encoding };
  if (
    direct &&
    direct.absolute === indexed.absolute &&
    direct.base === indexed.base &&
    direct.path === indexed.path &&
    direct.directory === indexed.directory
  )
    return { uri: indexed, encoding: artifact.encoding };
}

export function sarifArtifacts(run: Record<string, unknown>) {
  const bases = sarifObject(run.originalUriBaseIds);
  const artifacts = Array.isArray(run.artifacts) ? run.artifacts : [];
  const artifactEncodings = new Map<string, boolean>();
  for (const value of artifacts) {
    const artifact = sarifObject(value);
    if (artifact.encoding === undefined) continue;
    const uri = resolveUri(artifact.location, bases);
    if (!uri || uri.directory) continue;
    const key = uriKey(uri);
    const known = artifactEncodings.get(key);
    const encoding = supportedEncoding(artifact.encoding);
    artifactEncodings.set(
      key,
      known === undefined || known === encoding ? encoding : false,
    );
  }

  const hasProvenance =
    run.versionControlProvenance !== undefined &&
    !(
      Array.isArray(run.versionControlProvenance) &&
      run.versionControlProvenance.length === 0
    );
  const repositories: Repository[] = (
    Array.isArray(run.versionControlProvenance)
      ? run.versionControlProvenance
      : []
  ).map((entry: unknown) => {
    const { repositoryUri, revisionId, mappedTo } = sarifObject(entry);
    const mapping = sarifObject(mappedTo);
    const location =
      typeof mapping.uriBaseId === "string" &&
      (mapping.uri === "" || mapping.uri === undefined)
        ? { ...mapping, uri: "./" }
        : mapping;
    return {
      root: resolveUri(location, bases),
      repositoryUri:
        typeof repositoryUri === "string" &&
        repositoryUri.length <= MAX_URI_LENGTH
          ? repositoryUri
          : undefined,
      revision:
        typeof revisionId === "string" &&
        /^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(revisionId)
          ? revisionId.toLowerCase()
          : undefined,
      implicitRoot: mappedTo === undefined,
    };
  });

  return (value: unknown): SarifArtifact => {
    const location = sarifObject(value);
    const index = typeof location.index === "number" ? location.index : -1;
    const raw: unknown =
      location.uri ?? sarifObject(sarifObject(artifacts[index]).location).uri;
    const resolved = resolveArtifact(location, artifacts, bases);
    if (!resolved?.uri.path || resolved.uri.directory)
      return {
        path: typeof raw === "string" ? raw.slice(0, MAX_URI_LENGTH) : "",
      };

    const { uri: artifact, encoding } = resolved;
    const encodingSupported =
      encoding !== undefined
        ? supportedEncoding(encoding)
        : (artifactEncodings.get(uriKey(artifact)) ??
          supportedEncoding(run.defaultEncoding));
    if (!encodingSupported) return { path: artifact.path };
    const repoRelative =
      !artifact.absolute &&
      (!artifact.base || artifact.base.toLowerCase() === "%srcroot%");
    if (!hasProvenance) {
      return {
        path: artifact.path,
        source: repoRelative ? { path: artifact.path } : undefined,
      };
    }
    const candidates = repositories
      .flatMap((repository) => {
        const root = repository.root;
        if (
          root &&
          root.absolute === artifact.absolute &&
          root.base === artifact.base &&
          (!root.path || artifact.path.startsWith(root.path + "/"))
        )
          return [{ repository, rootPath: root.path }];
        if (
          repositories.length === 1 &&
          repoRelative &&
          repository.implicitRoot
        )
          return [{ repository, rootPath: "" }];
        return [];
      })
      .sort((first, second) => second.rootPath.length - first.rootPath.length);
    const [match, next] = candidates;
    if (
      !match ||
      match.rootPath.length === next?.rootPath.length ||
      !match.repository.revision ||
      !match.repository.repositoryUri
    )
      return { path: artifact.path };
    const path = match.rootPath
      ? artifact.path.slice(match.rootPath.length + 1)
      : artifact.path;
    if (path.includes(":")) return { path: artifact.path };
    return {
      path,
      source: {
        path,
        revision: {
          kind: "recorded",
          revision: match.repository.revision,
          repositoryUri: match.repository.repositoryUri,
        },
      },
    };
  };
}
