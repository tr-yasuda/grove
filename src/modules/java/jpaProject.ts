import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { withWorktreeLock } from "../git/serialize.ts";
import { javaJpaProjectDeclarations } from "./java.ts";
import { type JpaDeclaration, type JpaResult } from "./jpaDeclarations.ts";
import {
  collectJpaSources,
  type JpaProjectRequest,
  type JpaSource,
} from "./jpaSources.ts";
import { xmlJpaDeclarations } from "./jpaXml.ts";

const MAX_PROJECT_DECLARATIONS = 1024;
const MAX_PROJECT_JAVA_LINKS = 2048;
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

export async function searchJpaProject(
  cwd: string,
  request: JpaProjectRequest,
  signal?: AbortSignal,
  verifyOwnership?: () => Promise<void>,
): Promise<JpaProjectResult> {
  const snapshot = await withWorktreeLock(cwd, async () => {
    signal?.throwIfAborted();
    await verifyOwnership?.();
    return collectJpaSources(cwd, request, "jpa", signal);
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
