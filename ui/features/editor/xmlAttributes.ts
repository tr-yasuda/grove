import { parseXmlDocument, type Document, type Element } from "slimdom";
import { xmlAttributeRanges } from "./xmlAttributeRanges.ts";
import {
  MAX_XML_ATTRIBUTE_VALUE_CHARS,
  MAX_XML_EDIT_SOURCE_CHARS,
  type XmlAttributeRequest,
  type XmlAttributeResult,
  type TextEdit,
} from "./xmlAttributeRequest.ts";

// Monaco collapses 1,000 granular edits into one operation which can move bookmarks.
const MAX_XML_ATTRIBUTE_EDITS = 512;
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/";

function sameName(left: Element, right: Element) {
  return (
    left.localName === right.localName &&
    left.namespaceURI === right.namespaceURI
  );
}

function namespaceOf(element: Element, prefix: string | null) {
  if (prefix === null) return null;
  return prefix === "xml" ? XML_NAMESPACE : element.lookupNamespaceURI(prefix);
}

function attributeName(document: Document, element: Element, name: string) {
  const colon = name.indexOf(":");
  const prefix = colon === -1 ? null : name.slice(0, colon);
  const uri = namespaceOf(element, prefix);
  if ((prefix !== null && !uri) || uri === XMLNS_NAMESPACE) return undefined;
  try {
    return document.createAttributeNS(uri, name);
  } catch {
    return undefined;
  }
}

function inScopePrefix(element: Element, uri: string | null) {
  const seen = new Set<string>();
  // slimdom's lookupPrefix can return an ancestor's prefix hidden by a redeclaration.
  for (
    let scope: Element | null = element;
    scope;
    scope = scope.parentElement
  ) {
    for (const attribute of scope.attributes) {
      if (attribute.prefix !== "xmlns" || seen.has(attribute.localName))
        continue;
      if (attribute.value === uri) return attribute.localName;
      seen.add(attribute.localName);
    }
  }
}

function valueText(value: string, quote: "'" | '"') {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    "\t": "&#9;",
    "\r": "&#13;",
    "\n": "&#10;",
    [quote]: quote === '"' ? "&quot;" : "&apos;",
  };
  return value.replace(
    /[&<"'\t\r\n]/gu,
    (character) => entities[character] ?? character,
  );
}

export function analyzeXmlAttributes({
  source,
  cursor,
  edit,
}: XmlAttributeRequest): XmlAttributeResult {
  if (source.length > MAX_XML_EDIT_SOURCE_CHARS) return { kind: "sourceLimit" };
  if (edit && edit.value.length > MAX_XML_ATTRIBUTE_VALUE_CHARS)
    return { kind: "valueLimit" };
  // slimdom uses XML 1.0 line-end normalization for 1.1 declarations too.
  const version =
    /^\uFEFF?<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(["'])(1\.[0-9]+)\1/u.exec(
      source,
    )?.[2];
  if (version && version !== "1.0") return { kind: "version" };
  const ranges = xmlAttributeRanges(source, cursor);
  if (typeof ranges === "string") return { kind: ranges };
  let elements: Element[];
  let document: Document;
  try {
    document = parseXmlDocument(source);
    const root = document.documentElement;
    if (!root) return { kind: "syntax" };
    elements = [root, ...root.getElementsByTagName("*")];
  } catch {
    return { kind: "syntax" };
  }
  if (
    elements.length !== ranges.tags.length ||
    elements.some(
      (element, index) => element.tagName !== ranges.tags[index].name,
    )
  )
    return { kind: "syntax" };

  const anchor = ranges.target && elements[ranges.tags.indexOf(ranges.target)];
  if (!anchor) return { kind: "cursor" };
  const siblings = anchor.parentElement?.children.filter((element) =>
    sameName(element, anchor),
  ) ?? [anchor];
  if (!edit) {
    return {
      kind: "target",
      element: anchor.tagName,
      attributes: anchor.attributes
        .filter((attribute) => attribute.namespaceURI !== XMLNS_NAMESPACE)
        .map(({ name, value }) => ({ name, value })),
      hasSiblings: siblings.length > 1,
    };
  }

  const added = edit.operation === "add";
  const attribute = added
    ? attributeName(document, anchor, edit.name)
    : anchor.getAttributeNode(edit.name);
  if (!attribute || attribute.namespaceURI === XMLNS_NAMESPACE)
    return { kind: "name" };
  if (edit.operation === "change" && attribute.value === edit.value)
    return { kind: "noChange" };

  const { namespaceURI, localName, prefix, name } = attribute;
  const targets = new Set(edit.siblings ? siblings : [anchor]);
  const edits: TextEdit[] = [];
  let outputLength = source.length;
  for (const [index, element] of elements.entries()) {
    if (!targets.has(element)) continue;
    const current = element.getAttributeNodeNS(namespaceURI, localName);
    const tag = ranges.tags[index];
    let patch: TextEdit;
    if (added) {
      if (current) continue;
      let qualified = name;
      if (namespaceOf(element, prefix) !== namespaceURI) {
        const alias = inScopePrefix(element, namespaceURI);
        if (!alias) continue;
        qualified = `${alias}:${localName}`;
      }
      patch = {
        from: tag.insertAt,
        to: tag.insertAt,
        text: ` ${qualified}="${valueText(edit.value, '"')}"`,
      };
    } else {
      if (!current || current.value !== attribute.value) continue;
      const range = tag.attributes.get(current.name);
      if (!range) return { kind: "syntax" };
      patch =
        edit.operation === "remove"
          ? { from: range.from, to: range.to, text: "" }
          : {
              from: range.valueFrom,
              to: range.valueTo,
              text: valueText(edit.value, range.quote),
            };
    }
    edits.push(patch);
    outputLength += patch.text.length - (patch.to - patch.from);
    if (edits.length > MAX_XML_ATTRIBUTE_EDITS) return { kind: "editLimit" };
  }
  if (edits.length === 0) return { kind: "noChange" };
  if (outputLength > MAX_XML_EDIT_SOURCE_CHARS) return { kind: "sourceLimit" };

  let end = 0;
  const parts: string[] = [];
  for (const { from, to, text } of edits) {
    if (from < end || to < from) return { kind: "output" };
    parts.push(source.slice(end, from), text);
    end = to;
  }
  parts.push(source.slice(end));
  const replacement = parts.join("");
  try {
    parseXmlDocument(replacement);
  } catch {
    return { kind: "output" };
  }
  return { kind: "preview", replacement, edits };
}
