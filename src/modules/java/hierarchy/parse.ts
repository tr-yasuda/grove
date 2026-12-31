import { z } from "zod";
import type { JpaSource } from "../jpaSources.ts";
import { runHierarchyScan } from "./scan.ts";

const index = z
  .string()
  .regex(/^\d+$/u)
  .transform(Number)
  .pipe(z.int().nonnegative());
const coordinate = index.pipe(z.int().positive());
const name = z
  .base64()
  .transform((value) => Buffer.from(value, "base64").toString("utf8"))
  .pipe(z.string().min(1));
const header = z.tuple([
  z.literal("hierarchy"),
  index,
  z.enum(["true", "false"]),
]);
const typeRow = z.tuple([
  z.literal("type"),
  index,
  coordinate,
  coordinate,
  z.enum(["CLASS", "INTERFACE", "ENUM", "RECORD", "ANNOTATION_TYPE"]),
  name,
]);
const relation = z.enum(["extends", "implements"]);
const linkRow = z.tuple([z.literal("link"), index, relation, index]);
const missingRow = z.tuple([
  z.enum(["external", "unresolved"]),
  index,
  relation,
  name,
]);
const row = z.union([typeRow, linkRow, missingRow]);

export async function scanJavaHierarchy(
  sources: readonly JpaSource[],
  active: number,
  offset: number,
  signal: AbortSignal,
) {
  const output = await runHierarchyScan(
    sources,
    active,
    offset,
    signal,
    "type",
  );
  return typeof output === "string" ? readHierarchy(output, sources) : output;
}

function readHierarchy(output: string, sources: readonly JpaSource[]) {
  const [first, ...rows] = output.trimEnd().split(/\r?\n/u);
  if (first === "syntax" || first === "no-type" || first === "unverified")
    return { kind: first } as const;
  const [, center, partial] = header.parse(first.split("\t"));
  const declarations: {
    path: string;
    version: string;
    line: number;
    column: number;
    type: z.infer<typeof typeRow>[4];
    name: string;
  }[] = [];
  const edges = [];
  for (const line of rows) {
    const parsed = row.parse(line.split("\t"));
    if (parsed[0] === "type") {
      const [, sourceIndex, line, column, type, name] = parsed;
      const source = sources[sourceIndex];
      if (!source) throw Error("型階層のファイルを特定できませんでした。");
      declarations.push({
        path: source.path,
        version: source.version,
        line,
        column,
        type,
        name,
      });
    } else if (parsed[0] === "link") {
      const [, child, relation, parent] = parsed;
      edges.push({ kind: "link" as const, child, parent, relation });
    } else {
      const [kind, child, relation, name] = parsed;
      edges.push({ kind, child, relation, name });
    }
  }
  if (
    !declarations[center] ||
    edges.some(
      (edge) =>
        !declarations[edge.child] ||
        (edge.kind === "link" && !declarations[edge.parent]),
    )
  )
    throw Error("型階層の宣言を特定できませんでした。");
  return {
    kind: "hierarchy" as const,
    center,
    partial: partial === "true",
    declarations,
    edges,
  };
}
