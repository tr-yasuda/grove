import fontoxpath from "fontoxpath";
import { Document, type Element, Node, parseXmlDocument } from "slimdom";
import {
  MAX_XPATH_DOCUMENT_CHARS,
  MAX_XPATH_EXPRESSION_CHARS,
  MAX_XPATH_NAMESPACES_CHARS,
  MAX_XPATH_RESULTS,
  type XPathMatch,
  type XPathQuery,
  type XPathResult,
} from "./xpathQuery.ts";

const { evaluateXPath, parseScript } = fontoxpath;
const XQUERYX_NAMESPACE = "http://www.w3.org/2005/XQueryX";
const FONTOXPATH_NAMESPACE = "http://fontoxml.com/fontoxpath";
const XPATH_FUNCTION_NAMESPACE = "http://www.w3.org/2005/xpath-functions";
// FontoXPath resolves these prefixes before calling the namespace resolver.
const FIXED_NAMESPACES = new Map([
  ["xml", "http://www.w3.org/XML/1998/namespace"],
  ["xs", "http://www.w3.org/2001/XMLSchema"],
  ["fn", XPATH_FUNCTION_NAMESPACE],
  ["map", `${XPATH_FUNCTION_NAMESPACE}/map`],
  ["array", `${XPATH_FUNCTION_NAMESPACE}/array`],
  ["math", `${XPATH_FUNCTION_NAMESPACE}/math`],
  ["fontoxpath", FONTOXPATH_NAMESPACE],
  ["local", "http://www.w3.org/2005/xquery-local-functions"],
]);

const MAX_XPATH_CELL_CHARS = 1_024;

export async function evaluateXml({
  text,
  expression,
  namespaces,
}: XPathQuery): Promise<XPathResult> {
  if (text.length > MAX_XPATH_DOCUMENT_CHARS)
    return { error: "document-limit" };
  if (expression.length > MAX_XPATH_EXPRESSION_CHARS)
    return { error: "expression-limit" };
  if (namespaces.length > MAX_XPATH_NAMESPACES_CHARS)
    return { error: "namespace-limit" };
  if (hasDoctype(text)) return { error: "doctype" };

  let document: Document;
  try {
    document = parseXmlDocument(text, { treatCDataAsText: true });
  } catch {
    return { error: "xml" };
  }
  const bindings = namespaceBindings(namespaces, document);
  if (typeof bindings === "string") return { error: bindings };

  try {
    const options = {
      language: evaluateXPath.XPATH_3_1_LANGUAGE,
      namespaceResolver: (prefix: string) => bindings.get(prefix) ?? null,
      // FontoXPath sends fn:trace() values to console.log unless given a logger.
      logger: { trace: () => {} },
    };
    const program = parseScript<Element>(expression, options, new Document());
    if (usesExtension(program, bindings)) return { error: "extension" };

    const matches: XPathMatch[] = [];
    // The ALL_RESULTS API materializes the whole result sequence before returning.
    const results = evaluateXPath(
      program,
      document,
      null,
      null,
      evaluateXPath.ASYNC_ITERATOR_TYPE,
      options,
    );
    for await (const result of results) {
      if (matches.length === MAX_XPATH_RESULTS)
        return { matches, limited: true };
      if (result instanceof Node) {
        const path = evaluateXPath(
          "path(.)",
          result,
          null,
          null,
          evaluateXPath.STRING_TYPE,
        );
        const value = evaluateXPath(
          "string(.)",
          result,
          null,
          null,
          evaluateXPath.STRING_TYPE,
        );
        matches.push({
          type: "node",
          path: shorten(path),
          value: shorten(value),
        });
      } else {
        const type = typeof result;
        if (type !== "string" && type !== "number" && type !== "boolean")
          return { error: "result-type" };
        matches.push({ type, value: shorten(String(result)) });
      }
    }
    return { matches, limited: false };
  } catch (error) {
    return {
      error:
        error instanceof Error && error.message.startsWith("XPST0017:")
          ? "function"
          : "query",
    };
  }
}

function usesExtension(program: Element, bindings: Map<string, string>) {
  const functionNames = program.getElementsByTagNameNS(
    XQUERYX_NAMESPACE,
    "functionName",
  );
  const arrowFunctionNames = program
    .getElementsByTagNameNS(XQUERYX_NAMESPACE, "EQName")
    .filter((name) => name.parentElement?.localName === "arrowExpr");
  // Dynamic lookup can retrieve FontoXPath's extension functions by URI.
  return [...functionNames, ...arrowFunctionNames].some((name) => {
    const prefix = name.getAttributeNS(XQUERYX_NAMESPACE, "prefix") ?? "";
    const uri =
      name.getAttributeNS(XQUERYX_NAMESPACE, "URI") ?? bindings.get(prefix);
    return (
      name.textContent === "function-lookup" ||
      uri === FONTOXPATH_NAMESPACE ||
      (uri === undefined && prefix === "fontoxpath")
    );
  });
}

function hasDoctype(source: string) {
  const whitespace = /[ \r\n\t]*/y;
  let offset = source.startsWith("\uFEFF") ? 1 : 0;
  // A DTD can only occur in the prolog, between whitespace, comments or PIs.
  // Check before parsing, since slimdom expands entities from the internal subset.
  while (true) {
    whitespace.lastIndex = offset;
    whitespace.exec(source);
    offset = whitespace.lastIndex;
    if (source.startsWith("<!DOCTYPE", offset)) return true;

    const comment = source.startsWith("<!--", offset);
    if (!comment && !source.startsWith("<?", offset)) return false;
    const end = comment ? "-->" : "?>";
    const closed = source.indexOf(end, offset + (comment ? 4 : 2));
    if (closed === -1) return false;
    offset = closed + end.length;
  }
}

function namespaceBindings(text: string, document: Document) {
  const bindings = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const assignment = line.indexOf("=");
    if (assignment === -1) return "namespaces";
    const prefix = line.slice(0, assignment).trim();
    const uri = line.slice(assignment + 1).trim();
    if (
      !prefix ||
      !uri ||
      /\s/u.test(uri) ||
      bindings.has(prefix) ||
      prefix.includes(":")
    )
      return "namespaces";
    const fixedUri = FIXED_NAMESPACES.get(prefix);
    // The engine also treats Object.prototype properties as fixed prefixes.
    if (
      prefix === "xmlns" ||
      Object.hasOwn(Object.prototype, prefix) ||
      (fixedUri !== undefined && fixedUri !== uri)
    )
      return "namespace-reserved";
    try {
      document.createElementNS(uri, `${prefix}:binding`);
    } catch {
      return "namespaces";
    }
    bindings.set(prefix, uri);
  }
  return bindings;
}

function shorten(value: string) {
  if (value.length <= MAX_XPATH_CELL_CHARS) return value;
  const end = MAX_XPATH_CELL_CHARS - 1;
  const last = value.charCodeAt(end - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end) + "…";
}
