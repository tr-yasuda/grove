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
};

export type JavaSourceSnapshot = {
  path: string;
  directory?: string;
  version: string;
  purpose?: "kafkaTopics" | "cdi";
};

export type JpaSource = {
  path: string;
  content: string;
  fileName: string;
  version: string;
};

type ProjectSources =
  | { kind: "sources"; sources: JpaSource[]; skipped: number }
  | { kind: "projectTooLarge" | "projectMissingDirectory" };

export async function collectJpaSources(
  cwd: string,
  { path: activePath, source, directory }: JpaProjectRequest,
  mode: "jpa" | "java" | "cdi",
  signal?: AbortSignal,
): Promise<ProjectSources> {
  validatePath(activePath);
  if (directory !== undefined) {
    validatePath(directory);
    const target = resolve(cwd, directory);
    const stat = await lstat(target).catch(() => undefined);
    if (
      !stat?.isDirectory() ||
      (await realpath(target).catch(() => undefined)) !== target
    )
      return { kind: "projectMissingDirectory" };
  }
  const scope = directory ? ["--", `${directory}/`] : [];
  const files = new Set(
    nulFields(
      await git(
        cwd,
        [
          "ls-files",
          "--cached",
          "--others",
          "--exclude-standard",
          "--deduplicate",
          "-z",
          ...scope,
        ],
        undefined,
        undefined,
        signal,
      ),
    ),
  );
  if (!directory || activePath.startsWith(`${directory}/`))
    files.add(activePath);
  let filePaths = [...files].sort().filter((path) => {
    const name = posix.basename(path);
    return (
      !/^module-info\.java$/i.test(name) &&
      (mode === "cdi" || !/^package-info\.java$/i.test(name)) &&
      (mode === "jpa" || /\.java$/i.test(name)) &&
      jpaSourceName.safeParse(name).success
    );
  });
  if (mode !== "jpa" && filePaths.length > MAX_PROJECT_SOURCE_FILES) {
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

export function javaSourceSnapshotVersion(sources: JpaSource[]) {
  return fileTextVersion(
    JSON.stringify(sources.map(({ path, version }) => [path, version])),
  );
}

export async function verifyJavaSourceSnapshot(
  cwd: string,
  { path, directory, version, purpose }: JavaSourceSnapshot,
) {
  const snapshot = await collectJpaSources(
    cwd,
    { path, directory },
    purpose === "cdi" ? "cdi" : "java",
  );
  return (
    snapshot.kind === "sources" &&
    snapshot.skipped === 0 &&
    javaSourceSnapshotVersion(snapshot.sources) === version
  );
}
