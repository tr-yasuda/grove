import { parseXmlDocument, type Document, type Element } from "slimdom";

export const MAX_FACELETS_SOURCE_BYTES = 512 * 1024;
export const MAX_FACELETS_REFERENCES = 512;
const FACELETS_HTML_NS = "jakarta.faces.html";
const MAX_FACELETS_ELEMENT_DEPTH = 256;
const FACELETS_TAGS_NAMESPACES = new Set([
  "jakarta.faces.facelets",
  "http://xmlns.jcp.org/jsf/facelets",
  "http://java.sun.com/jsf/facelets",
]);
const TAGS_CORE_NAMESPACES = new Set([
  "jakarta.tags.core",
  "http://xmlns.jcp.org/jsp/jstl/core",
  "http://java.sun.com/jsp/jstl/core",
]);
const FACES_CORE_NAMESPACES = new Set([
  "jakarta.faces.core",
  "http://xmlns.jcp.org/jsf/core",
  "http://java.sun.com/jsf/core",
]);
const exportingCoreTags = new Set(["if", "set", "catch"]);
const implicitObjects = new Set([
  "application",
  "applicationScope",
  "cc",
  "component",
  "cookie",
  "externalContext",
  "facesContext",
  "flash",
  "flow",
  "flowScope",
  "header",
  "headerValues",
  "initParam",
  "param",
  "paramValues",
  "request",
  "requestScope",
  "resource",
  "session",
  "sessionScope",
  "view",
  "viewScope",
]);
const reservedWords = new Set([
  "and",
  "div",
  "empty",
  "eq",
  "false",
  "ge",
  "gt",
  "instanceof",
  "le",
  "lt",
  "mod",
  "ne",
  "not",
  "null",
  "or",
  "true",
]);
const identifier = String.raw`[$_\p{ID_Start}][$\p{ID_Continue}]*`;
const valueExpression = new RegExp(
  `^#\\{[ \\t\\r\\n]*(${identifier})[ \\t\\r\\n]*\\.[ \\t\\r\\n]*(${identifier})[ \\t\\r\\n]*\\}$`,
  "u",
);

function allowsDocumentType(source: string) {
  const markup = /<!--|<!\[CDATA\[|<\?|<!DOCTYPE/g;
  const simpleDoctype = /<!DOCTYPE\s+html\s*>/y;
  for (let match = markup.exec(source); match; match = markup.exec(source)) {
    if (match[0] === "<!DOCTYPE") {
      simpleDoctype.lastIndex = match.index;
      if (!simpleDoctype.test(source)) return false;
      markup.lastIndex = simpleDoctype.lastIndex;
      continue;
    }
    const terminator =
      match[0] === "<!--" ? "-->" : match[0] === "<?" ? "?>" : "]]>";
    const end = source.indexOf(terminator, markup.lastIndex);
    if (end < 0) return false;
    markup.lastIndex = end + terminator.length;
  }
  return true;
}

function* descendantElements(root: Document | Element) {
  const first = root.firstElementChild;
  const pending = first ? [{ element: first, depth: 1 }] : [];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { element, depth } = entry;
    yield entry;
    if (element.nextElementSibling)
      pending.push({ element: element.nextElementSibling, depth });
    if (element.firstElementChild)
      pending.push({ element: element.firstElementChild, depth: depth + 1 });
  }
}

function isDynamicName(name: string | undefined) {
  return name?.includes("#{") || name?.includes("${");
}

function mayBindName(value: string | null, bean: string) {
  const name = value?.trim();
  return name === bean || isDynamicName(name);
}

function exportedName(element: Element) {
  const { namespaceURI, localName } = element;
  if (!namespaceURI) return null;
  if (FACELETS_TAGS_NAMESPACES.has(namespaceURI) && localName === "param")
    return element.getAttributeNS(null, "name");
  if (
    (TAGS_CORE_NAMESPACES.has(namespaceURI) &&
      exportingCoreTags.has(localName)) ||
    (FACES_CORE_NAMESPACES.has(namespaceURI) && localName === "loadBundle")
  )
    return element.getAttributeNS(null, "var");
  return null;
}

function hasLocalBinding(
  element: Element,
  composition: Element | undefined,
  bean: string,
) {
  for (
    let ancestor = element.parentElement;
    ancestor && ancestor !== composition;
    ancestor = ancestor.parentElement
  ) {
    if (
      mayBindName(ancestor.getAttributeNS(null, "var"), bean) ||
      mayBindName(ancestor.getAttributeNS(null, "varStatus"), bean)
    )
      return true;
  }
  return false;
}

export type FaceletsValue = {
  element: string;
  expression: string;
  bean: string;
  property: string;
  writable: boolean;
};

export function readFaceletsValues(source: string) {
  if (Buffer.byteLength(source) > MAX_FACELETS_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;
  if (!allowsDocumentType(source)) return { kind: "syntax" } as const;
  let document;
  try {
    document = parseXmlDocument(source);
  } catch {
    return { kind: "syntax" } as const;
  }
  let composition: Element | undefined;
  for (const { element, depth } of descendantElements(document)) {
    if (depth > MAX_FACELETS_ELEMENT_DEPTH) return { kind: "tooDeep" } as const;
    if (
      !composition &&
      element.localName === "composition" &&
      element.namespaceURI !== null &&
      FACELETS_TAGS_NAMESPACES.has(element.namespaceURI)
    )
      composition = element;
  }

  const namesSetByTags = new Set<string>();
  const fields: Element[] = [];
  for (const { element } of descendantElements(composition ?? document)) {
    const name = exportedName(element)?.trim();
    if (isDynamicName(name)) return { kind: "values", references: [] } as const;
    if (name) namesSetByTags.add(name);
    if (element.namespaceURI === FACELETS_HTML_NS) fields.push(element);
  }
  const references: FaceletsValue[] = [];
  for (const element of fields) {
    const writable = element.localName === "inputText";
    if (!writable && element.localName !== "outputText") continue;
    const expression = element.getAttributeNS(null, "value");
    if (!expression) continue;
    const match = valueExpression.exec(expression);
    if (!match) continue;
    const [, bean, property] = match;
    if (
      implicitObjects.has(bean) ||
      reservedWords.has(bean) ||
      reservedWords.has(property) ||
      namesSetByTags.has(bean) ||
      hasLocalBinding(element, composition, bean)
    )
      continue;
    if (references.length === MAX_FACELETS_REFERENCES)
      return { kind: "tooManyReferences" } as const;
    references.push({
      element: element.tagName,
      expression,
      bean,
      property,
      writable,
    });
  }
  return { kind: "values", references } as const;
}
