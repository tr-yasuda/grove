import { z } from "zod";

export const JAVA_VALUE_FLOW_MAX_SOURCE_BYTES = 512 * 1024;
export const JAVA_VALUE_FLOW_MAX_POINTS = 200;

const offset = z.int().min(0).max(JAVA_VALUE_FLOW_MAX_SOURCE_BYTES);
export const javaValueFlowQuery = z
  .strictObject({
    text: z.string().max(JAVA_VALUE_FLOW_MAX_SOURCE_BYTES),
    offset,
  })
  .refine(({ text, offset }) => offset <= text.length);
export type JavaValueFlowQuery = z.infer<typeof javaValueFlowQuery>;

export type JavaValueFlowSpan = { start: number; end: number };
const pointKinds = [
  "parameter",
  "write",
  "read",
  "literal",
  "external",
  "argument",
  "return",
  "condition",
  "throw",
  "receiver",
  "store",
] as const;
export type JavaValueFlowPoint = JavaValueFlowSpan & {
  kind: (typeof pointKinds)[number];
};

const problems = [
  "selection",
  "source-syntax",
  "unresolved",
  "unsupported",
  "unreachable",
  "uninitialized",
  "limit",
  "depth-limit",
] as const;

export type JavaValueFlowResult =
  | {
      kind: "flow";
      target: JavaValueFlowSpan;
      origins: JavaValueFlowPoint[];
      uses: JavaValueFlowPoint[];
    }
  | { kind: (typeof problems)[number] | "jdk" | "timeout" };

export function readJavaValueFlow(
  output: string,
  query: JavaValueFlowQuery,
): JavaValueFlowResult {
  const invalid = () => Error("Java の値の解析結果を読み取れませんでした。");
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  const problem = problems.find((kind) => kind === status);
  if (problem && rows.length === 0) return { kind: problem };
  if (status !== "flow" || rows.length > 1 + 2 * JAVA_VALUE_FLOW_MAX_POINTS)
    throw invalid();

  function span(startText: string, endText: string): JavaValueFlowSpan {
    if (!/^\d+$/.test(startText) || !/^\d+$/.test(endText)) throw invalid();
    const [start, end] = [Number(startText), Number(endText)];
    if (start >= end || end > query.text.length) throw invalid();
    return { start, end };
  }

  const targetFields = rows.shift()?.split("\t");
  if (targetFields?.length !== 2) throw invalid();
  const target = span(targetFields[0], targetFields[1]);
  if (query.offset < target.start || query.offset > target.end) throw invalid();
  const origins: JavaValueFlowPoint[] = [];
  const uses: JavaValueFlowPoint[] = [];
  for (const row of rows) {
    const fields = row.split("\t");
    if (fields.length !== 4) throw invalid();
    const [direction, role, startText, endText] = fields;
    const kind = pointKinds.find((point) => point === role);
    const points =
      direction === "from" ? origins : direction === "to" ? uses : undefined;
    if (!kind || !points || points.length >= JAVA_VALUE_FLOW_MAX_POINTS)
      throw invalid();
    points.push({ kind, ...span(startText, endText) });
  }
  return { kind: "flow", target, origins, uses };
}
