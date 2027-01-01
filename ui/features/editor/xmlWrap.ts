import type { Document, Element } from "slimdom";
import type { TextEdit, XmlWrapEdit } from "./xmlEditRequest.ts";
import type { XmlTagRange } from "./xmlTagRanges.ts";

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";

function namespaceAt(scope: Element | null, prefix: string | null) {
  return prefix === "xml"
    ? XML_NAMESPACE
    : (scope?.lookupNamespaceURI(prefix) ?? null);
}

export function prepareXmlWrap(
  document: Document,
  anchor: Element,
  edit: XmlWrapEdit,
) {
  const colon = edit.name.indexOf(":");
  const prefix = colon < 0 ? null : edit.name.slice(0, colon);
  const namespaceURI = namespaceAt(
    edit.contents ? anchor : anchor.parentElement,
    prefix,
  );
  if (prefix === "xmlns" || (prefix !== null && namespaceURI === null))
    return "wrapName";
  try {
    // The DOM name validator reserves bare "xmlns", which XML Namespaces permits as an element name.
    if (edit.name !== "xmlns")
      document.createElementNS(namespaceURI, edit.name);
  } catch {
    return "wrapName";
  }

  const open = `<${edit.name}>`;
  const close = `</${edit.name}>`;
  return (
    element: Element,
    tag: XmlTagRange,
  ): TextEdit[] | "emptyContents" | "wrapNamespace" => {
    if (edit.contents) {
      if (tag.empty || tag.startTagEnd === tag.closeFrom)
        return "emptyContents";
      // Declaring a different binding on the wrapper would also rebind the existing contents.
      if (namespaceAt(element, prefix) !== namespaceURI) return "wrapNamespace";
    }
    const from = edit.contents ? tag.startTagEnd : tag.from;
    const to = edit.contents ? tag.closeFrom : tag.to;
    return [
      { from, to: from, text: open },
      { from: to, to, text: close },
    ];
  };
}
