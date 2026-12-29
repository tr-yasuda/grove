import { z } from "zod";
import { withWorktreeLock } from "../git/serialize.ts";
import { singleRootHql } from "./hqlQuery.ts";
import {
  analyzeJpaJavaSources,
  javaAnalysisLine,
  javaAnalysisSourceIndex,
  javaAnalysisText,
} from "./jpaJavaAnalysis.ts";
import {
  MAX_JPA_DECLARATIONS,
  MAX_JPA_SOURCE_BYTES,
} from "./jpaDeclarations.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  mainJavaRoot,
  type JavaSourceSnapshot,
  type JpaSource,
} from "./jpaSources.ts";

const row = z.union([
  z.tuple([z.literal("possibleEntity"), javaAnalysisText]),
  z.tuple([
    z.literal("query"),
    javaAnalysisLine,
    javaAnalysisText,
    javaAnalysisText,
  ]),
  z.tuple([
    z.literal("entity"),
    javaAnalysisSourceIndex,
    javaAnalysisLine,
    javaAnalysisText,
  ]),
  z.tuple([
    z.literal("attribute"),
    javaAnalysisSourceIndex,
    javaAnalysisLine,
    javaAnalysisText,
    javaAnalysisText,
  ]),
]);

type Declaration = {
  name: string;
  path: string;
  line: number;
  version: string;
};
type Query = {
  name: string;
  line: number;
  entity: Declaration;
  attributes: Declaration[];
};

function addToIndex<Key, Value>(
  index: Map<Key, Value[]>,
  key: Key,
  value: Value,
) {
  const entries = index.get(key);
  if (entries) entries.push(value);
  else index.set(key, [value]);
}

function hqlDeclarations(output: string, sources: readonly JpaSource[]) {
  const [header, ...rows] = output.replace(/\r?\n$/u, "").split(/\r?\n/u);
  if (header !== "hql")
    return {
      kind: z
        .enum(["syntax", "hqlIncomplete", "hqlUnknownEntityName", "hqlTooMany"])
        .parse(header),
    };

  const entities = new Map<string, Declaration[]>();
  const possibleEntityNames = new Set<string>();
  const attributes = new Map<string, Declaration[]>();
  const queries = [];
  for (const raw of rows) {
    const parsed = row.parse(raw.split("\t"));
    if (parsed[0] === "possibleEntity") {
      possibleEntityNames.add(parsed[1]);
      continue;
    }
    if (parsed[0] === "query") {
      queries.push(parsed);
      continue;
    }
    const [kind, index, line, entityName, attributeName] = parsed;
    const { path, version } = sources[index];
    const declaration = {
      name: attributeName ?? entityName,
      path,
      version,
      line,
    };
    if (kind === "entity") addToIndex(entities, entityName, declaration);
    else addToIndex(attributes, entityName, declaration);
  }

  const matches: Query[] = [];
  let links = 0;
  for (const [, line, name, query] of queries) {
    const parsed = singleRootHql(query);
    if (!parsed) continue;
    const candidates = entities.get(parsed.entity);
    if (possibleEntityNames.has(parsed.entity) || candidates?.length !== 1)
      continue;
    const [entity] = candidates;
    const declarations = attributes.get(parsed.entity) ?? [];
    const selected = [];
    for (const name of parsed.attributes) {
      const candidates = declarations.filter(
        (attribute) => attribute.name === name,
      );
      if (candidates.length === 1) selected.push(candidates[0]);
    }
    links += selected.length + 1;
    if (links > MAX_JPA_DECLARATIONS) return { kind: "hqlTooMany" } as const;
    matches.push({ name, line, entity, attributes: selected });
  }
  return { kind: "hql", queries: matches } as const;
}

export async function searchHqlProject(
  cwd: string,
  { path, source }: { path: string; source: string },
  signal: AbortSignal,
  verifyOwnership: () => Promise<void>,
  session: string,
) {
  const directory = mainJavaRoot(path);
  if (!directory) return { kind: "hqlOutsideRoot" } as const;
  if (Buffer.byteLength(source) > MAX_JPA_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;
  const files = await withWorktreeLock(cwd, async () => {
    signal.throwIfAborted();
    await verifyOwnership();
    return collectJpaSources(
      cwd,
      { path, source, directory, mainJavaOnly: true },
      "scopedJava",
      signal,
    );
  });
  if (files.kind !== "sources")
    return {
      kind: files.kind === "projectTooLarge" ? "hqlScopeTooLarge" : files.kind,
    } as const;
  if (files.skipped) return { kind: "hqlIncomplete" } as const;
  const { sources } = files;
  const result = hqlDeclarations(
    await analyzeJpaJavaSources(
      sources,
      sources.findIndex((file) => file.path === path),
      "hql",
      signal,
    ),
    sources,
  );
  if (result.kind !== "hql") return result;
  const snapshot: JavaSourceSnapshot = {
    path,
    directory,
    version: javaSourceSnapshotVersion(sources, session),
    purpose: "hql",
  };
  return { ...result, snapshot };
}
