import { z } from "zod";

export const JAVA_CODE_PATTERN_MAX_SOURCE_BYTES = 512 * 1024;
export const JAVA_CODE_PATTERN_MAX_EXPRESSION_BYTES = 4 * 1024;
export const JAVA_CODE_PATTERN_MAX_MATCHES = 100;

const offset = z.int().nonnegative().max(JAVA_CODE_PATTERN_MAX_SOURCE_BYTES);
const range = z.strictObject({ start: offset, end: offset });
const expression = z.string().max(JAVA_CODE_PATTERN_MAX_EXPRESSION_BYTES);
export const javaCodePatternQuery = z.strictObject({
  text: z.string().max(JAVA_CODE_PATTERN_MAX_SOURCE_BYTES),
  pattern: expression,
  replace: z
    .strictObject({
      expression,
      ranges: range.array().min(1).max(JAVA_CODE_PATTERN_MAX_MATCHES),
    })
    .optional(),
});

export type JavaCodePatternQuery = z.infer<typeof javaCodePatternQuery>;
export type JavaCodePatternRange = z.infer<typeof range>;
export type JavaCodePatternEdit = JavaCodePatternRange & { text: string };
const problems = [
  "source-syntax",
  "pattern-syntax",
  "replacement-syntax",
  "unbound-placeholder",
  "unsafe-replacement",
  "limit",
  "replacement-limit",
  "depth-limit",
  "selection",
] as const;
type Problem = (typeof problems)[number];

export type JavaCodePatternResult =
  | { kind: "matches"; matches: JavaCodePatternRange[]; limited: boolean }
  | { kind: "preview"; edits: JavaCodePatternEdit[] }
  | { kind: Problem | "jdk" };

export function readJavaCodePattern(
  output: string,
  query: JavaCodePatternQuery,
): JavaCodePatternResult {
  const invalid = () => Error("Java の構文検索結果を読み取れませんでした。");
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  const problem = problems.find((kind) => kind === status);
  if (problem && !rows.length) return { kind: problem };
  if (rows.length > JAVA_CODE_PATTERN_MAX_MATCHES) throw invalid();
  function readRange(startText: string, endText: string) {
    const start = Number(startText);
    const end = Number(endText);
    if (start >= end || end > query.text.length) throw invalid();
    return { start, end };
  }
  if (!query.replace && (status === "matches" || status === "limited")) {
    const matches = rows.map((row) => {
      const fields = /^([0-9]+)\t([0-9]+)$/.exec(row);
      if (!fields) throw invalid();
      return readRange(fields[1], fields[2]);
    });
    return { kind: "matches", matches, limited: status === "limited" };
  }
  if (query.replace && status === "preview") {
    const selection = [...query.replace.ranges].sort(
      (left, right) => left.start - right.start,
    );
    if (rows.length !== selection.length) throw invalid();
    let previous = 0;
    const edits = rows.map((row, index) => {
      const fields = /^([0-9]+)\t([0-9]+)\t([A-Za-z0-9+/]+={0,2})$/.exec(row);
      if (!fields) throw invalid();
      const span = readRange(fields[1], fields[2]);
      if (
        span.start < previous ||
        span.start !== selection[index].start ||
        span.end !== selection[index].end
      )
        throw invalid();
      previous = span.end;
      const bytes = Buffer.from(fields[3], "base64");
      if (bytes.toString("base64") !== fields[3]) throw invalid();
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes);
      return { ...span, text };
    });
    return { kind: "preview", edits };
  }
  throw invalid();
}
