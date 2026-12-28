import {
  jsonpath,
  JSONPathEnvironment,
  type JSONPathQuery,
  type JSONValue,
} from "json-p3";
import { findNodeAtLocation } from "jsonc-parser";
import { preservesNumber, readJsonDocument } from "./jsonPathDocument.ts";
import {
  MAX_JSON_PATH_DOCUMENT_CHARS,
  MAX_JSON_PATH_DOCUMENT_DEPTH,
  MAX_JSON_PATH_EXPRESSION_CHARS,
  MAX_JSON_PATH_EXPRESSION_DEPTH,
  MAX_JSON_PATH_RESULTS,
  type JsonPathError,
  type JsonPathMatch,
  type JsonPathQuery,
  type JsonPathResult,
} from "./jsonPathQuery.ts";

type Segment = JSONPathQuery["segments"][number];
type Filter = Extract<Segment["selectors"][number], { expression: unknown }>;
type FilterExpression = Filter["expression"];

const MAX_PATH_PREVIEW_CHARS = 1_024;
const MAX_VALUE_PREVIEW_CHARS = 320;
const MAX_JSON_PATH_DOCUMENT_READS = 100_000;
const environment = new JSONPathEnvironment({
  maxExpressionDepth: MAX_JSON_PATH_EXPRESSION_DEPTH,
  maxRecursionDepth: MAX_JSON_PATH_DOCUMENT_DEPTH + 1,
});
for (const [name, RegexFunction] of [
  ["match", jsonpath.Match],
  ["search", jsonpath.Search],
] as const) {
  const builtin = new RegexFunction({ escapeAnchors: true });
  environment.functions[name] = {
    argTypes: builtin.argTypes,
    returnType: builtin.returnType,
    call(value: unknown, pattern: unknown) {
      // RFC 9485 excludes Cs; json-p3's I-Regexp checker accepts it.
      if (
        typeof value !== "string" ||
        typeof pattern !== "string" ||
        /(?:^|[^\\])(?:\\\\)*\\[pP]\{Cs\}/u.test(pattern)
      )
        return false;
      return builtin.call(value, engineRegexPattern(pattern));
    },
  };
}

export function evaluateJsonPath({
  text,
  expression,
}: JsonPathQuery): JsonPathResult {
  if (text.length > MAX_JSON_PATH_DOCUMENT_CHARS)
    return { error: "document-limit" };
  if (expression.length > MAX_JSON_PATH_EXPRESSION_CHARS)
    return { error: "expression-limit" };
  const document = readJsonDocument(text);
  if ("error" in document) return document;

  if (/\p{Surrogate}/u.test(expression)) return { error: "query" };
  let query: JSONPathQuery;
  try {
    query = environment.compile(expression);
  } catch (error) {
    return {
      error:
        error instanceof jsonpath.JSONPathRecursionError
          ? "expression-depth"
          : "query",
    };
  }
  if (hasInvalidGroup(query.segments)) return { error: "query" };
  const expressionError = validateExpressionTokens(expression);
  if (expressionError) return { error: expressionError };

  const matches: JsonPathMatch[] = [];
  try {
    for (const match of query.findIter(limitDocumentReads(document.value))) {
      if (matches.length === MAX_JSON_PATH_RESULTS)
        return { matches, limited: true };
      const node = findNodeAtLocation(document.tree, match.location);
      if (!node) return { error: "evaluation" };
      const previewEnd =
        node.offset + Math.min(node.length, MAX_VALUE_PREVIEW_CHARS + 1);
      matches.push({
        offset: node.offset,
        path: normalizedPathPreview(match.location),
        value: preview(
          text.slice(node.offset, previewEnd),
          MAX_VALUE_PREVIEW_CHARS,
        ),
      });
    }
    return { matches, limited: false };
  } catch (error) {
    return {
      error: error instanceof DocumentReadLimit ? "work-limit" : "evaluation",
    };
  }
}

class DocumentReadLimit extends Error {}

function limitDocumentReads(value: JSONValue): JSONValue {
  // findIter materializes filter subqueries before yielding outer matches.
  // Count reads there too, so those intermediates cannot grow until timeout.
  let remainingReads = MAX_JSON_PATH_DOCUMENT_READS;
  const objects = new WeakMap<object, JSONValue>();

  function wrap(value: JSONValue): JSONValue {
    if (value === null || typeof value !== "object") return value;
    const previous = objects.get(value);
    if (previous) return previous;
    const proxy = new Proxy(value, {
      get(target, key, receiver) {
        if (remainingReads-- <= 0) throw new DocumentReadLimit();
        // The evaluator reads both objects by key during equality checks.
        // Inherited prototype values are outside the JSON data model.
        if (!Object.hasOwn(target, key)) return undefined;
        return wrap(Reflect.get(target, key, receiver));
      },
    });
    objects.set(value, proxy);
    return proxy;
  }

  return wrap(value);
}

function normalizedPathPreview(location: readonly (string | number)[]) {
  // json-p3 3.1 prints keys that start with "~" as extension selectors.
  let path = "$";
  for (const part of location) {
    if (typeof part === "number") {
      path += `[${part}]`;
    } else {
      const name = JSON.stringify(part)
        .slice(1, -1)
        .replace(/\\\\|\\"/g, (escaped) => (escaped === '\\"' ? '"' : escaped))
        .replaceAll("'", "\\'");
      path += `['${name}']`;
    }
    if (path.length > MAX_PATH_PREVIEW_CHARS)
      return preview(path, MAX_PATH_PREVIEW_CHARS);
  }
  return path;
}

function preview(text: string, maxChars: number) {
  return text.length > maxChars
    ? `${text.slice(0, maxChars - 1).replace(/\p{Surrogate}$/u, "")}…`
    : text;
}

function engineRegexPattern(pattern: string) {
  // I-Regexp permits \- anywhere. ECMAScript /u permits it within a
  // character class; elsewhere a plain "-" already represents a hyphen.
  if (!pattern.includes("\\-")) return pattern;
  let inClass = false;
  return pattern.replace(/\\[\s\S]|\[|\]/g, (token) => {
    if (token === "[") inClass = true;
    if (token === "]") inClass = false;
    return !inClass && token === "\\-" ? "-" : token;
  });
}

function hasInvalidGroup(segments: Segment[]): boolean {
  return segments.some(({ selectors }) =>
    selectors.some(
      (selector) =>
        "expression" in selector &&
        hasInvalidGroupedCondition(selector.expression),
    ),
  );
}

function hasInvalidGroupedCondition(expression: FilterExpression): boolean {
  // json-p3 skips the standalone condition checks inside parentheses.
  // RFC 9535 requires a logical expression inside each group.
  if ("expr" in expression) {
    const inner = expression.expr;
    const logical =
      "segments" in inner ||
      "right" in inner ||
      "expr" in inner ||
      ("arguments" in inner &&
        environment.functions[inner.name].returnType === jsonpath.LOGICAL_TYPE);
    return !logical || hasInvalidGroupedCondition(inner);
  }
  if ("segments" in expression) return hasInvalidGroup(expression.segments);
  if ("arguments" in expression)
    return expression.arguments.some(hasInvalidGroupedCondition);
  return (
    ("left" in expression && hasInvalidGroupedCondition(expression.left)) ||
    ("right" in expression && hasInvalidGroupedCondition(expression.right))
  );
}

function validateExpressionTokens(
  expression: string,
): JsonPathError | undefined {
  // json-p3 converts numeric literals to Number and accepts a trailing comma
  // in a function call. Inspect these tokens in the original expression.
  const tokens =
    /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[a-zA-Z_\u{0080}-\u{10ffff}][a-zA-Z_0-9\u{0080}-\u{10ffff}]*|(,[ \t\r\n]*\))|(-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/gu;
  for (const [, trailingComma, literal] of expression.matchAll(tokens)) {
    if (trailingComma !== undefined) return "query";
    if (literal !== undefined && !preservesNumber(literal))
      return "expression-number";
  }
}
