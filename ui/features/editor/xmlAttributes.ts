import type { Document, Element } from "slimdom";
import type { XmlTagRange } from "./xmlTagRanges.ts";
import type { XmlAttributeEdit, TextEdit } from "./xmlEditRequest.ts";
const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
export const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/";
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

export function prepareXmlAttributeEdit(
  document: Document,
  anchor: Element,
  edit: XmlAttributeEdit,
) {
  const added = edit.operation === "add";
  const attribute = added
    ? attributeName(document, anchor, edit.name)
    : anchor.getAttributeNode(edit.name);
  if (!attribute || attribute.namespaceURI === XMLNS_NAMESPACE) return "name";
  if (edit.operation === "change" && attribute.value === edit.value)
    return "noChange";

  const { namespaceURI, localName, prefix, name } = attribute;
  return (
    element: Element,
    tag: XmlTagRange,
  ): TextEdit | "syntax" | undefined => {
    const current = element.getAttributeNodeNS(namespaceURI, localName);
    if (added) {
      if (current) return;
      let qualified = name;
      if (namespaceOf(element, prefix) !== namespaceURI) {
        const alias = inScopePrefix(element, namespaceURI);
        if (!alias) return;
        qualified = `${alias}:${localName}`;
      }
      return {
        from: tag.insertAt,
        to: tag.insertAt,
        text: ` ${qualified}="${valueText(edit.value, '"')}"`,
      };
    }
    if (!current || current.value !== attribute.value) return;
    const range = tag.attributes.get(current.name);
    if (!range) return "syntax";
    return edit.operation === "remove"
      ? { from: range.from, to: range.to, text: "" }
      : {
          from: range.valueFrom,
          to: range.valueTo,
          text: valueText(edit.value, range.quote),
        };
  };
}
