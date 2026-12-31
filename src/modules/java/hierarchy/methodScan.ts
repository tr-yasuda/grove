import { z } from "zod";
import type { JpaSource } from "../jpaSources.ts";
import { runHierarchyScan } from "./scan.ts";

const index = z
  .string()
  .regex(/^\d+$/u)
  .transform(Number)
  .pipe(z.int().nonnegative());
const coordinate = index.pipe(z.int().positive());
const encodedText = z
  .base64()
  .transform((value) => Buffer.from(value, "base64").toString("utf8"))
  .pipe(z.string().min(1));
const boolean = z
  .enum(["true", "false"])
  .transform((value) => value === "true");
const location = [index, coordinate, coordinate, encodedText] as const;
const header = z.tuple([z.literal("methods"), boolean]);
const methodRow = z.tuple([
  z.enum(["selected", "ancestor", "effective"]),
  ...location,
  encodedText,
  boolean,
]);
const descendantRow = z.tuple([
  z.literal("descendant"),
  ...location,
  z.enum(["declared", "inherited", "required", "unknown", "outsideScope"]),
]);
const row = z.union([methodRow, descendantRow]);

export type TypeDeclaration = {
  name: string;
  path: string;
  version: string;
  line: number;
  column: number;
};

export type MethodDeclaration = TypeDeclaration & {
  signature: string;
  abstract: boolean;
};

export async function scanMethodHierarchy(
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
    "method",
  );
  return typeof output === "string"
    ? readMethodHierarchy(output, sources)
    : output;
}

function readMethodHierarchy(output: string, sources: readonly JpaSource[]) {
  const [first, ...rows] = output.trimEnd().split(/\r?\n/u);
  if (first === "syntax" || first === "no-method" || first === "unverified")
    return { kind: first } as const;

  const [, partial] = header.parse(first.split("\t"));
  let selected: MethodDeclaration | undefined;
  const ancestors: MethodDeclaration[] = [];
  const descendants: {
    type: TypeDeclaration;
    status: z.infer<typeof descendantRow>[5];
    methods: MethodDeclaration[];
  }[] = [];
  for (const line of rows) {
    const parsed = row.parse(line.split("\t"));
    const [kind, sourceIndex, lineNumber, column, name] = parsed;
    const source = sources[sourceIndex];
    if (!source) throw Error("メソッド階層のファイルを特定できませんでした。");
    const type = {
      name,
      path: source.path,
      version: source.version,
      line: lineNumber,
      column,
    };
    if (kind === "descendant") {
      descendants.push({ type, status: parsed[5], methods: [] });
      continue;
    }
    const method = { ...type, signature: parsed[5], abstract: parsed[6] };
    const descendant = descendants.at(-1);
    if (kind === "selected" && !selected) selected = method;
    else if (kind === "ancestor") ancestors.push(method);
    else if (kind === "effective" && descendant)
      descendant.methods.push(method);
    else throw Error("メソッド階層の宣言を特定できませんでした。");
  }
  if (!selected) throw Error("メソッド階層の宣言を特定できませんでした。");
  return {
    kind: "methods" as const,
    partial,
    selected,
    ancestors,
    descendants,
  };
}
