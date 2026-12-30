import { jspJavaDirectory } from "./webappLayout.ts";
import { servletJavaDirectory } from "./servlet/path.ts";
import { lstat, realpath } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { fileTextVersion } from "../editor/location.ts";
import { git, nulFields } from "../git/cli.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { text, validatePath } from "../git/validation.ts";
import { jpaSourceName, MAX_JPA_SOURCE_BYTES } from "./jpaDeclarations.ts";

const MAX_PROJECT_SOURCE_FILES = 1024;
const MAX_PROJECT_SOURCE_BYTES = 16 * 1024 * 1024;

export type JpaProjectRequest = {
  path: string;
  source?: string;
  directory?: string;
  mainJavaOnly?: true;
};

export type JavaSourceSnapshot = {
  path: string;
  directory?: string;
  version: string;
  purpose?:
    | "kafkaTopics"
    | "cdi"
    | "springBeans"
    | "springPointcuts"
    | "jakartaFind"
    | "hql"
    | "hierarchy"
    | "servlet"
    | "jspBean"
    | "facelets";
};

export type JpaSource = {
  path: string;
  content: string;
  fileName: string;
  version: string;
};

type SourceMode = "jpa" | "java" | "cdi" | "scopedJava";

type ProjectSources =
  | { kind: "sources"; sources: JpaSource[]; skipped: number }
  | { kind: "projectTooLarge" | "projectMissingDirectory" };

export function mainJavaRoot(path: string) {
  const root = /^((?:.*\/)?src\/(main|test)\/java)\//u.exec(path);
  return root?.[2] === "main" ? root[1] : undefined;
}

export function faceletsJavaRoot(path: string) {
  if (!path.toLowerCase().endsWith(".xhtml")) return undefined;
  const module = /^((?:.*\/)?)src\/main\/webapp\/.+/u.exec(path)?.[1];
  return module === undefined ? undefined : module + "src/main/java";
}

async function listProjectSourcePaths(
  cwd: string,
  { path: activePath, source, directory, mainJavaOnly }: JpaProjectRequest,
  mode: SourceMode,
  signal?: AbortSignal,
) {
  validatePath(activePath);
  if (directory !== undefined) {
    validatePath(directory);
    const target = resolve(cwd, directory);
    const stat = await lstat(target).catch(() => undefined);
    if (
      !stat?.isDirectory() ||
      (await realpath(target).catch(() => undefined)) !== target
    )
      return undefined;
  }
  const scope = directory ? ["--", `${directory}/`] : [];
  const recheckScope = mode === "scopedJava";
  const entries = nulFields(
    await git(
      cwd,
      [
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        ...(recheckScope ? ["--deleted", "-t"] : ["--deduplicate"]),
        "-z",
        ...scope,
      ],
      undefined,
      undefined,
      signal,
    ),
  );
  const files = new Set(
    recheckScope ? entries.map((entry) => entry.slice(2)) : entries,
  );
  if (recheckScope) {
    for (const entry of entries) {
      if (entry.startsWith("R ")) files.delete(entry.slice(2));
    }
  }
  if (
    (!directory || activePath.startsWith(`${directory}/`)) &&
    (!recheckScope ||
      files.has(activePath) ||
      (await lstat(resolve(cwd, activePath)).catch(() => undefined))?.isFile())
  )
    files.add(activePath);
  let filePaths = [...files].sort().filter((path) => {
    const name = posix.basename(path);
    return (
      !/^module-info\.java$/i.test(name) &&
      (mode === "cdi" ||
        mode === "scopedJava" ||
        !/^package-info\.java$/i.test(name)) &&
      (mode === "jpa" || /\.java$/i.test(name)) &&
      (!mainJavaOnly ||
        (path.endsWith(".java") && mainJavaRoot(path) === directory)) &&
      jpaSourceName.safeParse(name).success
    );
  });
  if (
    mode !== "jpa" &&
    !recheckScope &&
    filePaths.length > MAX_PROJECT_SOURCE_FILES
  ) {
    const deleted = new Set(
      nulFields(
        await git(
          cwd,
          ["ls-files", "--deleted", "-z", ...scope],
          undefined,
          undefined,
          signal,
        ),
      ),
    );
    filePaths = filePaths.filter(
      (path) =>
        (path === activePath && source !== undefined) || !deleted.has(path),
    );
  }
  if (recheckScope && filePaths.length <= MAX_PROJECT_SOURCE_FILES) {
    const candidates = new Set(filePaths);
    for (const entry of entries) {
      if (!entry.startsWith("S ")) continue;
      const path = entry.slice(2);
      if (!candidates.has(path)) continue;
      signal?.throwIfAborted();
      validatePath(path);
      try {
        await lstat(resolve(cwd, path));
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          candidates.delete(path);
        else throw error;
      }
    }
    return [...candidates];
  }
  return filePaths;
}

export async function collectJpaSources(
  cwd: string,
  request: JpaProjectRequest,
  mode: SourceMode,
  signal?: AbortSignal,
): Promise<ProjectSources> {
  const { path: activePath, source } = request;
  const filePaths = await listProjectSourcePaths(cwd, request, mode, signal);
  if (!filePaths) return { kind: "projectMissingDirectory" };
  if (filePaths.length > MAX_PROJECT_SOURCE_FILES)
    return { kind: "projectTooLarge" };

  const sources: JpaSource[] = [];
  let bytes = 0;
  let skipped = 0;
  for (const path of filePaths) {
    signal?.throwIfAborted();
    let content: string;
    try {
      if (path === activePath && (source !== undefined || mode === "jpa")) {
        if (source === undefined) {
          skipped++;
          continue;
        }
        content = source;
      } else {
        const target = await checked(cwd, path);
        if (target.stat.size > MAX_JPA_SOURCE_BYTES) {
          skipped++;
          continue;
        }
        content = text(await readCheckedBytes(target));
      }
    } catch (error) {
      // Deleted tracked files stay in ls-files until their deletion is staged.
      if (
        mode !== "jpa" &&
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      )
        continue;
      skipped++;
      continue;
    }
    const size = Buffer.byteLength(content);
    if (size > MAX_JPA_SOURCE_BYTES) {
      skipped++;
      continue;
    }
    bytes += size;
    if (bytes > MAX_PROJECT_SOURCE_BYTES) return { kind: "projectTooLarge" };
    sources.push({
      path,
      content,
      fileName: posix.basename(path),
      version: fileTextVersion(content),
    });
  }

  return { kind: "sources", sources, skipped };
}

export function javaSourceSnapshotVersion(
  sources: JpaSource[],
  session?: string,
) {
  const files = sources.map(({ path, version }) => [path, version]);
  return fileTextVersion(
    JSON.stringify(session === undefined ? files : [session, files]),
  );
}

export async function verifyJavaSourceSnapshot(
  cwd: string,
  { path, directory, version, purpose }: JavaSourceSnapshot,
  session: string,
) {
  const recheckScope =
    purpose === "hql" ||
    purpose === "hierarchy" ||
    purpose === "springPointcuts" ||
    purpose === "servlet" ||
    purpose === "jspBean" ||
    purpose === "facelets";
  const sessionBound = purpose === "springBeans" || recheckScope;
  const expectedRoot =
    purpose === "servlet"
      ? servletJavaDirectory(path)
      : purpose === "jspBean"
        ? jspJavaDirectory(path)
        : mainJavaRoot(path);
  if (recheckScope && (!directory || directory !== expectedRoot)) return false;
  const request = {
    path,
    directory,
    mainJavaOnly: sessionBound || purpose === "jakartaFind" || undefined,
  } as const;
  const snapshot = await collectJpaSources(
    cwd,
    request,
    recheckScope ? "scopedJava" : purpose === "cdi" ? "cdi" : "java",
  );
  if (
    snapshot.kind !== "sources" ||
    snapshot.skipped !== 0 ||
    javaSourceSnapshotVersion(
      snapshot.sources,
      sessionBound ? session : undefined,
    ) !== version
  )
    return false;
  if (!recheckScope) return true;
  // 先に読んだファイルが別の候補の読み取り中に書き換わっても、パス一覧は変わらない。
  const current = await collectJpaSources(cwd, request, "scopedJava");
  if (
    current.kind !== "sources" ||
    current.skipped !== 0 ||
    javaSourceSnapshotVersion(current.sources, session) !== version
  )
    return false;
  const currentPaths = await listProjectSourcePaths(cwd, request, "scopedJava");
  return (
    currentPaths?.length === current.sources.length &&
    currentPaths.every(
      (filePath, index) => filePath === current.sources[index].path,
    )
  );
}
