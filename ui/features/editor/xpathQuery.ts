// Limit the string copied from Monaco and the number and size of rows sent back.
export const MAX_XPATH_DOCUMENT_CHARS = 512 * 1024;
export const MAX_XPATH_EXPRESSION_CHARS = 4_096;
export const MAX_XPATH_NAMESPACES_CHARS = 4_096;
export const XPATH_TIMEOUT_MS = 2_000;
export const MAX_XPATH_RESULTS = 100;

export type XPathQuery = {
  text: string;
  expression: string;
  namespaces: string;
};

export type XPathMatch =
  | { type: "node"; path: string; value: string }
  | { type: "string" | "number" | "boolean"; value: string };

export type XPathError =
  | "document-limit"
  | "expression-limit"
  | "namespace-limit"
  | "namespaces"
  | "namespace-reserved"
  | "doctype"
  | "xml"
  | "query"
  | "function"
  | "extension"
  | "result-type";

export type XPathResult =
  | { matches: XPathMatch[]; limited: boolean }
  | { error: XPathError };
