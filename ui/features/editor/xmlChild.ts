import type { Document, Element } from "slimdom";
import type { XmlTagRange } from "./xmlTagRanges.ts";
import type { TextEdit, XmlChildEdit } from "./xmlEditRequest.ts";

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

function childNamespace(parent: Element, prefix: string | null) {
  return prefix === "xml" ? XML_NAMESPACE : parent.lookupNamespaceURI(prefix);
}

function escapeText(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;")
    .replaceAll("\n", "&#10;");
}

function namespaceDeclaration(prefix: string | null, uri: string | null) {
  const name = prefix === null ? "xmlns" : `xmlns:${prefix}`;
  const value = escapeText(uri ?? "")
    .replaceAll('"', "&quot;")
    .replaceAll("\t", "&#9;");
  return ` ${name}="${value}"`;
}

export function prepareXmlChildInsertion(
  document: Document,
  anchor: Element,
  edit: XmlChildEdit,
) {
  const colon = edit.name.indexOf(":");
  const prefix = colon < 0 ? null : edit.name.slice(0, colon);
  const namespaceURI = childNamespace(anchor, prefix);
  if (prefix === "xmlns" || (prefix !== null && namespaceURI === null))
    return "childName";
  try {
    // The DOM name validator reserves bare "xmlns", which XML Namespaces permits as an element name.
    if (edit.name !== "xmlns")
      document.createElementNS(namespaceURI, edit.name);
  } catch {
    return "childName";
  }

  const localName = edit.name.slice(colon + 1);
  const declaration = namespaceDeclaration(prefix, namespaceURI);
  const value = escapeText(edit.value);
  return (parent: Element, tag: XmlTagRange): TextEdit | undefined => {
    if (
      edit.skipExisting &&
      parent.children.some(
        (child) =>
          child.namespaceURI === namespaceURI && child.localName === localName,
      )
    )
      return;
    const binding =
      childNamespace(parent, prefix) === namespaceURI ? "" : declaration;
    const child =
      value.length === 0
        ? `<${edit.name}${binding}/>`
        : `<${edit.name}${binding}>${value}</${edit.name}>`;
    return {
      from: tag.closeFrom,
      to: tag.empty ? tag.to : tag.closeFrom,
      text: tag.empty ? `>${child}</${tag.name}>` : child,
    };
  };
}
