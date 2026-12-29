export const MAX_CODE_PATTERN_SOURCE_CODE_UNITS = 512 * 1024;
export const MAX_CODE_PATTERN_QUERY_CODE_UNITS = 4096;
export const MAX_CODE_PATTERN_RESULTS = 100;

export type CodePatternQuery = {
  text: string;
  pattern: string;
  language: "javascript" | "typescript";
  path: string;
};

export type CodePatternMatch = { offset: number; preview: string };

export type CodePatternError =
  | "pattern"
  | "source"
  | "pattern-limit"
  | "source-limit";

export type CodePatternResult =
  | { matches: CodePatternMatch[]; limited: boolean }
  | { error: CodePatternError };
