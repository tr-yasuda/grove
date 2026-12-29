import type { KotlinToolFailure } from "./toolProcess.ts";

export const KOTLIN_PATTERN_MAX_SOURCE_BYTES = 1024 * 1024;
export const KOTLIN_PATTERN_MAX_QUERY_BYTES = 8 * 1024;
export const KOTLIN_PATTERN_MAX_MATCHES = 200;

export type KotlinPatternSpan = { start: number; end: number };
export type KotlinPatternResult =
  | { kind: "matches"; matches: KotlinPatternSpan[]; limited: boolean }
  | {
      kind:
        | KotlinToolFailure
        | "busy"
        | "changed"
        | "inputLimit"
        | "querySyntax"
        | "sourceSyntax"
        | "temporaryDirectory"
        | "invalidOutput";
    };

export function readKotlinPatternResult(
  output: string,
  textLength: number,
): KotlinPatternResult {
  const [status, ...rows] = output.replace(/\r?\n$/, "").split(/\r?\n/);
  if (!rows.length && (status === "querySyntax" || status === "sourceSyntax"))
    return { kind: status };
  const limited = status === "limited";
  if (
    (status !== "matches" && !limited) ||
    rows.length > KOTLIN_PATTERN_MAX_MATCHES ||
    (limited && rows.length !== KOTLIN_PATTERN_MAX_MATCHES)
  )
    return { kind: "invalidOutput" };
  const matches: KotlinPatternSpan[] = [];
  for (const row of rows) {
    const range = /^(\d+)\t(\d+)$/.exec(row);
    if (!range) return { kind: "invalidOutput" };
    const start = Number(range[1]);
    const end = Number(range[2]);
    const previous = matches.at(-1);
    if (
      start >= end ||
      end > textLength ||
      (previous &&
        (start < previous.start ||
          (start === previous.start && end >= previous.end)))
    )
      return { kind: "invalidOutput" };
    matches.push({ start, end });
  }
  return { kind: "matches", matches, limited };
}
