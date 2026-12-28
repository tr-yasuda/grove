export const MAX_JSON_PATH_DOCUMENT_CHARS = 512 * 1024;
export const MAX_JSON_PATH_EXPRESSION_CHARS = 4_096;
export const MAX_JSON_PATH_EXPRESSION_DEPTH = 30;
export const MAX_JSON_PATH_DOCUMENT_DEPTH = 100;
export const MAX_JSON_PATH_RESULTS = 100;

export type JsonPathQuery = { text: string; expression: string };

export type JsonPathMatch = {
  offset: number;
  path: string;
  value: string;
};

export type JsonPathError =
  | "document-limit"
  | "expression-limit"
  | "expression-depth"
  | "document-depth"
  | "json"
  | "duplicate-key"
  | "unicode"
  | "document-number"
  | "expression-number"
  | "query"
  | "work-limit"
  | "evaluation";

export type JsonPathResult =
  | { matches: JsonPathMatch[]; limited: boolean }
  | { error: JsonPathError };
