import { withWorktreeLock } from "../git/serialize.ts";
import { javaSpringRepositorySources } from "./java.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  type JpaProjectRequest,
  type JavaSourceSnapshot,
} from "./jpaSources.ts";
import { MAX_JPA_SOURCE_BYTES } from "./jpaDeclarations.ts";
import {
  repositoryProperties,
  type RepositoryMethod,
} from "./springRepositoryProperties.ts";

type RepositorySearchResult =
  | {
      kind: "repository";
      methods: RepositoryMethod[];
      snapshot: JavaSourceSnapshot;
    }
  | {
      kind:
        | "projectTooLarge"
        | "projectTooMany"
        | "projectMissingDirectory"
        | "repositoryIncomplete"
        | "repositoryOutsideDirectory"
        | "syntax"
        | "tooLarge";
    };

export async function searchSpringRepository(
  cwd: string,
  request: JpaProjectRequest & { source: string },
  signal: AbortSignal,
  verifyOwnership: () => Promise<void>,
): Promise<RepositorySearchResult> {
  const { path, directory, source } = request;
  if (directory && !path.startsWith(`${directory}/`))
    return { kind: "repositoryOutsideDirectory" };
  if (Buffer.byteLength(source) > MAX_JPA_SOURCE_BYTES)
    return { kind: "tooLarge" };
  const snapshot = await withWorktreeLock(cwd, async () => {
    signal.throwIfAborted();
    await verifyOwnership();
    return collectJpaSources(cwd, request, "java", signal);
  });
  if (snapshot.kind !== "sources") return { kind: snapshot.kind };
  if (snapshot.skipped) return { kind: "repositoryIncomplete" };

  const units = await javaSpringRepositorySources(snapshot.sources, signal);
  const parsed = [];
  for (const [index, unit] of units.entries()) {
    if (!unit)
      return {
        kind:
          snapshot.sources[index].path === path
            ? "syntax"
            : "repositoryIncomplete",
      };
    parsed.push({ file: snapshot.sources[index], unit });
  }
  const methods = repositoryProperties(parsed, path);
  if (!methods) return { kind: "projectTooMany" };
  return {
    kind: "repository",
    methods,
    snapshot: {
      path,
      directory,
      version: javaSourceSnapshotVersion(snapshot.sources),
    },
  };
}
