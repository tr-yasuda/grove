import type { JSONValue } from "json-p3";
import { parseTree, type Node, type ParseError } from "jsonc-parser";
import {
  MAX_JSON_PATH_DOCUMENT_DEPTH,
  type JsonPathError,
} from "./jsonPathQuery.ts";

type JsonDocument = { value: JSONValue; tree: Node } | { error: JsonPathError };

export function readJsonDocument(text: string): JsonDocument {
  let value: JSONValue;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: "json" };
  }

  const errors: ParseError[] = [];
  let tree: Node | undefined;
  try {
    tree = parseTree(text, errors, { disallowComments: true });
  } catch (error) {
    return { error: error instanceof RangeError ? "document-depth" : "json" };
  }
  if (!tree || errors.length) return { error: "json" };
  const error = validateNode(tree, text, 0);
  return error ? { error } : { value, tree };
}

function validateNode(
  node: Node,
  text: string,
  depth: number,
): JsonPathError | undefined {
  switch (node.type) {
    case "string":
      return /\p{Surrogate}/u.test(node.value) ? "unicode" : undefined;
    case "number":
      return preservesNumber(text.slice(node.offset, node.offset + node.length))
        ? undefined
        : "document-number";
    case "array":
    case "object":
      if (depth >= MAX_JSON_PATH_DOCUMENT_DEPTH) return "document-depth";
      if (node.type === "object") {
        const names = new Set<string>();
        for (const property of node.children ?? []) {
          const name: unknown = property.children?.[0]?.value;
          if (typeof name !== "string") return "json";
          if (names.has(name)) return "duplicate-key";
          names.add(name);
        }
      }
      for (const child of node.children ?? []) {
        const error = validateNode(child, text, depth + 1);
        if (error) return error;
      }
      return;
    case "property":
      for (const child of node.children ?? []) {
        const error = validateNode(child, text, depth);
        if (error) return error;
      }
  }
}

export function preservesNumber(literal: string) {
  const value = Number(literal);
  return (
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value)) &&
    decimalDigits(literal) === decimalDigits(String(value))
  );
}

function decimalDigits(literal: string) {
  const [mantissa, exponent] = literal.split(/[eE]/, 2);
  const [integer, fraction = ""] = mantissa.replace(/^-/, "").split(".", 2);
  const digits = (integer + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  let significantLength = digits.length;
  while (digits[significantLength - 1] === "0") significantLength--;
  const significant = digits.slice(0, significantLength);
  const power =
    Number(exponent ?? 0) -
    fraction.length +
    digits.length -
    significant.length;
  return `${mantissa.startsWith("-") ? "-" : ""}${significant}e${power}`;
}
