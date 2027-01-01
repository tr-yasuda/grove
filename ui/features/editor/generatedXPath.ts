import fontoxpath from "fontoxpath";
import {
  Attr,
  Document,
  Element,
  type Node,
  parseXmlDocument,
  ProcessingInstruction,
} from "slimdom";
import {
  MAX_XPATH_DOCUMENT_CHARS,
  MAX_XPATH_EXPRESSION_CHARS,
} from "./xpathQuery.ts";
import { xmlNodeAtCursor } from "./xmlNodeAtCursor.ts";
import { xmlTagRanges } from "./xmlTagRanges.ts";

export type GeneratedXPathRequest = { text: string; cursor: number };

export type GeneratedXPathResult =
  | { expression: string }
  | {
      error:
        | "cursor"
        | "version"
        | "doctype"
        | "xml"
        | "document-limit"
        | "expression-limit"
        | "unverified";
    };

export function generateXPath({
  text,
  cursor,
}: GeneratedXPathRequest): GeneratedXPathResult {
  if (text.length > MAX_XPATH_DOCUMENT_CHARS)
    return { error: "document-limit" };
  if (!Number.isInteger(cursor) || cursor < 0 || cursor >= text.length) {
    return { error: "cursor" };
  }
  const ranges = xmlTagRanges(text, cursor);
  if (typeof ranges === "string") {
    if (ranges === "version" || ranges === "doctype") return { error: ranges };
    return { error: "xml" };
  }

  let document: Document;
  try {
    document = parseXmlDocument(text, { treatCDataAsText: true });
  } catch {
    return { error: "xml" };
  }
  const target = xmlNodeAtCursor(text, cursor, document, ranges.tags);
  if (target === "unverified") return { error: target };
  if (!target) return { error: "cursor" };
  const preferred = buildPath(target, "preferred");
  if (preferred && selectsTarget(preferred, target, document)) {
    return { expression: preferred };
  }
  if (!preferred) {
    const shorter = buildPath(target, "shortest");
    if (shorter && selectsTarget(shorter, target, document))
      return { expression: shorter };
  }
  const positional = buildPath(target, "position");
  if (!positional) return { error: "expression-limit" };
  if (positional !== preferred && selectsTarget(positional, target, document)) {
    return { expression: positional };
  }
  return { error: "unverified" };
}

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const IDENTIFYING_ATTRIBUTES = [
  { namespace: XML_NAMESPACE, localName: "id", selector: "@xml:id" },
  { namespace: null, localName: "id", selector: "@id" },
  { namespace: null, localName: "name", selector: "@name" },
] as const;

function xpathString(value: string) {
  // FontoXPath normalizes literal CR, and the XPath input is a single-line field.
  if (/[\r\n]/u.test(value)) {
    const json = JSON.stringify(value).replaceAll("'", "''");
    return `parse-json('${json}')`;
  }
  return `"${value.replaceAll('"', '""')}"`;
}

function nameTest(node: Element | Attr) {
  const { localName, namespaceURI } = node;
  if (namespaceURI === null)
    return node instanceof Attr ? localName : `Q{}${localName}`;
  // EQName cannot express braces or preserve significant whitespace in a URI.
  if (/[{}\s]/u.test(namespaceURI)) {
    return `*:${localName}[namespace-uri() = ${xpathString(namespaceURI)}]`;
  }
  return `Q{${namespaceURI}}${localName}`;
}

type PathStrategy = "preferred" | "shortest" | "position";
function identifyingPredicate(
  target: Element,
  siblings: Element[],
  strategy: PathStrategy,
) {
  if (strategy === "position") return;
  let best: string | undefined;
  for (const { namespace, localName, selector } of IDENTIFYING_ATTRIBUTES) {
    const value = target.getAttributeNS(namespace, localName);
    if (!value || value.length >= MAX_XPATH_EXPRESSION_CHARS) continue;
    if (
      siblings.every(
        (sibling) =>
          sibling === target ||
          sibling.getAttributeNS(namespace, localName) !== value,
      )
    ) {
      const predicate = `[${selector} = ${xpathString(value)}]`;
      if (strategy === "preferred") return predicate;
      if (!best || predicate.length < best.length) best = predicate;
    }
  }
  return best;
}

function pathStep(node: Node, strategy: PathStrategy) {
  if (node instanceof Attr) return `@${nameTest(node)}`;

  const siblings = node.parentNode?.childNodes ?? [];
  if (node instanceof Element) {
    const name = nameTest(node);
    const sameName = siblings.filter(
      (sibling): sibling is Element =>
        sibling instanceof Element &&
        sibling.localName === node.localName &&
        sibling.namespaceURI === node.namespaceURI,
    );
    if (sameName.length <= 1) return name;
    const identity = identifyingPredicate(node, sameName, strategy);
    return name + (identity ?? `[${sameName.indexOf(node) + 1}]`);
  }

  const sameKind = siblings.filter(
    (sibling) =>
      sibling.nodeType === node.nodeType && sibling.nodeName === node.nodeName,
  );
  const test =
    node instanceof ProcessingInstruction
      ? `processing-instruction(${xpathString(node.target)})`
      : node.nodeType === node.COMMENT_NODE
        ? "comment()"
        : "text()";
  return sameKind.length > 1 ? `${test}[${sameKind.indexOf(node) + 1}]` : test;
}

function buildPath(target: Node, strategy: PathStrategy) {
  const steps: string[] = [];
  const alternatives: { index: number; step: string; saving: number }[] = [];
  let length = 0;
  let minimumLength = 0;
  for (let node: Node | null = target; node && !(node instanceof Document);) {
    const step = pathStep(node, strategy);
    const position =
      strategy === "shortest" && node instanceof Element
        ? pathStep(node, "position")
        : step;
    const saving = step.length - position.length;
    if (saving > 0)
      alternatives.push({ index: steps.length, step: position, saving });
    length += step.length + 1;
    minimumLength += Math.min(step.length, position.length) + 1;
    if (minimumLength > MAX_XPATH_EXPRESSION_CHARS) return;
    steps.push(step);
    node = node instanceof Attr ? node.ownerElement : node.parentNode;
  }
  // 長い識別属性だけを位置指定に替え、短い識別属性は並べ替え後にも使えるよう残す。
  if (length > MAX_XPATH_EXPRESSION_CHARS) {
    for (const alternative of alternatives.sort(
      (a, b) => b.saving - a.saving,
    )) {
      steps[alternative.index] = alternative.step;
      length -= alternative.saving;
      if (length <= MAX_XPATH_EXPRESSION_CHARS) break;
    }
  }
  return "/" + steps.reverse().join("/");
}

function selectsTarget(expression: string, target: Node, document: Document) {
  try {
    const matches = fontoxpath.evaluateXPathToNodes<Node>(expression, document);
    return matches.length === 1 && matches[0] === target;
  } catch {
    return false;
  }
}
