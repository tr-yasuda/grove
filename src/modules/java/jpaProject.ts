import { lstat, realpath } from "node:fs/promises";
import { posix, resolve } from "node:path";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { fileTextVersion } from "../editor/location.ts";
import { git, nulFields } from "../git/cli.ts";
import { checked, readCheckedBytes } from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { text, validatePath } from "../git/validation.ts";
import { javaJpaProjectDeclarations } from "./java.ts";
import {
  jpaSourceName,
  MAX_JPA_SOURCE_BYTES,
  type JpaDeclaration,
  type JpaResult,
} from "./jpaDeclarations.ts";
import { xmlJpaDeclarations } from "./jpaXml.ts";

const MAX_PROJECT_SOURCE_FILES = 1024;
const MAX_PROJECT_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_PROJECT_DECLARATIONS = 1024;
const MAX_PROJECT_JAVA_LINKS = 2048;
export type JpaProjectRequest = {
  path: string;
  source?: string;
  directory?: string;
};
export type JpaProjectLocation = {
  path: string;
  line: number;
  version: string;
};
export type JpaProjectDeclaration = JpaDeclaration &
  JpaProjectLocation & {
    candidates: JpaProjectLocation[];
  };
export type JpaProjectResult =
  | {
      kind: "project";
      declarations: JpaProjectDeclaration[];
      skipped: number;
      javaUnavailable: boolean;
    }
  | { kind: "projectTooLarge" | "projectTooMany" | "projectMissingDirectory" };

type JpaSource = {
  path: string;
  content: string;
  fileName: string;
  version: string;
};

type ProjectSources =
  | { kind: "sources"; sources: JpaSource[]; skipped: number }
  | { kind: "projectTooLarge" | "projectMissingDirectory" };

async function collectProjectSources(
  cwd: string,
  { path: activePath, source, directory }: JpaProjectRequest,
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
          ...(directory ? ["--", `${directory}/`] : []),
        ],
        undefined,
        undefined,
        signal,
      ),
    ),
  );
  if (!directory || activePath.startsWith(`${directory}/`))
    files.add(activePath);
  const filePaths = [...files].sort().filter((path) => {
    const name = posix.basename(path);
    return (
      !/^(?:module|package)-info\.java$/i.test(name) &&
      jpaSourceName.safeParse(name).success
    );
  });
  if (filePaths.length > MAX_PROJECT_SOURCE_FILES)
    return { kind: "projectTooLarge" };

  const sources: JpaSource[] = [];
  let bytes = 0;
  let skipped = 0;
  for (const path of filePaths) {
    signal?.throwIfAborted();
    let content: string;
    try {
      if (path === activePath) {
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
    } catch {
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

export async function searchJpaProject(
  cwd: string,
  request: JpaProjectRequest,
  signal?: AbortSignal,
  verifyOwnership?: () => Promise<void>,
): Promise<JpaProjectResult> {
  const snapshot = await withWorktreeLock(cwd, async () => {
    signal?.throwIfAborted();
    await verifyOwnership?.();
    return collectProjectSources(cwd, request, signal);
  });
  if (snapshot.kind !== "sources") return { kind: snapshot.kind };
  const { sources } = snapshot;
  let { skipped } = snapshot;
  const javaSources = sources.filter(({ fileName }) =>
    /\.java$/i.test(fileName),
  );
  const javaResults = await javaJpaProjectDeclarations(
    javaSources,
    signal,
  ).catch(() => {
    signal?.throwIfAborted();
    return undefined;
  });
  const results = new Map<JpaSource, JpaResult>(
    javaResults
      ? javaSources.map((file, index) => [file, javaResults[index]])
      : [],
  );
  const javaUnavailable = javaResults === undefined;
  const javaLocations = new Map<string, JpaProjectLocation[]>();
  const declarations: JpaProjectDeclaration[] = [];
  for (const file of sources) {
    signal?.throwIfAborted();
    let result = results.get(file);
    if (
      /\.xml$/i.test(file.fileName) &&
      /persistence-unit|entity-mappings/.test(file.content)
    ) {
      await yieldToEventLoop();
      signal?.throwIfAborted();
      result = xmlJpaDeclarations(file.content);
    }
    if (!result) continue;
    if (result.kind !== "declarations") {
      skipped++;
      continue;
    }
    for (const declaration of result.declarations) {
      const location = {
        path: file.path,
        version: file.version,
        line: declaration.line,
      };
      if (declaration.kind === "java-class") {
        const candidates = javaLocations.get(declaration.owner) ?? [];
        candidates.push(location);
        javaLocations.set(declaration.owner, candidates);
      } else {
        declarations.push({ ...declaration, ...location, candidates: [] });
        if (declarations.length > MAX_PROJECT_DECLARATIONS)
          return { kind: "projectTooMany" };
      }
    }
  }
  let javaLinks = 0;
  for (const declaration of declarations) {
    const { kind, owner, name } = declaration;
    if (kind === "class")
      declaration.candidates = javaLocations.get(name) ?? [];
    if (
      kind === "entity" ||
      kind === "mapped-superclass" ||
      kind === "embeddable"
    )
      declaration.candidates = javaLocations.get(owner) ?? [];
    javaLinks += declaration.candidates.length;
    if (javaLinks > MAX_PROJECT_JAVA_LINKS) return { kind: "projectTooMany" };
  }
  return { kind: "project", declarations, skipped, javaUnavailable };
}
