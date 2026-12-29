import { z } from "zod";
import { withWorktreeLock } from "../git/serialize.ts";
import {
  analyzeJpaJavaSources,
  javaAnalysisLine,
  javaAnalysisSourceIndex,
  javaAnalysisText,
} from "./jpaJavaAnalysis.ts";
import { MAX_JPA_SOURCE_BYTES } from "./jpaDeclarations.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  mainJavaRoot,
  type JavaSourceSnapshot,
  type JpaSource,
} from "./jpaSources.ts";

const match = z.tuple([
  javaAnalysisText,
  javaAnalysisLine,
  javaAnalysisText,
  z.enum(["by", "parameterName"]),
  javaAnalysisText,
  javaAnalysisSourceIndex,
  javaAnalysisLine,
]);

async function scanJakartaFind(
  sources: readonly JpaSource[],
  active: number,
  signal: AbortSignal,
) {
  const output = await analyzeJpaJavaSources(sources, active, "find", signal);
  const [header, ...rows] = output.trimEnd().split(/\r?\n/u);
  if (header !== "jakartaFind")
    return {
      kind: z
        .enum([
          "syntax",
          "jakartaFindIncomplete",
          "unresolved",
          "jakartaFindTooMany",
        ])
        .parse(header),
    };
  return {
    kind: header,
    matches: rows.map((row) => {
      const [method, methodLine, parameter, mappedBy, field, index, line] =
        match.parse(row.split("\t"));
      const { path, version } = sources[index];
      return {
        method,
        methodLine,
        parameter,
        mappedBy,
        field,
        path,
        line,
        version,
      };
    }),
  } as const;
}

export async function searchJakartaFind(
  cwd: string,
  { path, source }: { path: string; source: string },
  signal: AbortSignal,
  verifyOwnership: () => Promise<void>,
) {
  const directory = mainJavaRoot(path);
  if (!directory) return { kind: "jakartaFindOutsideRoot" } as const;
  if (Buffer.byteLength(source) > MAX_JPA_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;
  const snapshot = await withWorktreeLock(cwd, async () => {
    signal.throwIfAborted();
    await verifyOwnership();
    return collectJpaSources(
      cwd,
      { path, source, directory, mainJavaOnly: true },
      "java",
      signal,
    );
  });
  if (snapshot.kind !== "sources")
    return {
      kind:
        snapshot.kind === "projectTooLarge"
          ? "jakartaFindTooLarge"
          : snapshot.kind,
    } as const;
  if (snapshot.skipped) return { kind: "jakartaFindIncomplete" } as const;
  const { sources } = snapshot;
  const result = await scanJakartaFind(
    sources,
    sources.findIndex((file) => file.path === path),
    signal,
  );
  if (result.kind !== "jakartaFind") return result;
  const javaSnapshot: JavaSourceSnapshot = {
    path,
    directory,
    version: javaSourceSnapshotVersion(sources),
    purpose: "jakartaFind",
  };
  return { ...result, snapshot: javaSnapshot };
}
