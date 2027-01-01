import type { Element } from "slimdom";
import { XMLNS_NAMESPACE } from "./xmlAttributes.ts";
import type { TextEdit } from "./xmlEditRequest.ts";
import type { XmlTagRange } from "./xmlTagRanges.ts";

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const INHERITED_XML_ATTRIBUTES = new Set(["base", "lang", "space"]);

function losesXmlContext(element: Element) {
  return element.attributes.some(
    ({ namespaceURI, localName, prefix, value }) => {
      if (namespaceURI === XML_NAMESPACE)
        return INHERITED_XML_ATTRIBUTES.has(localName);
      if (namespaceURI !== XMLNS_NAMESPACE) return false;

      const binding = prefix === "xmlns" ? localName : null;
      const inherited =
        binding === "xml"
          ? XML_NAMESPACE
          : (element.parentElement?.lookupNamespaceURI(binding) ?? null);
      return inherited !== (value || null);
    },
  );
}

export function planXmlUnwrap(
  elements: Element[],
  tags: XmlTagRange[],
  targets: ReadonlySet<Element>,
  maxEdits: number,
):
  | { kind: "unwrapContext"; offset: number }
  | { kind: "editLimit" }
  | { kind: "edits"; edits: TextEdit[]; attributes: number; empty: number } {
  const edits: TextEdit[] = [];
  let attributes = 0;
  let empty = 0;
  for (const [index, element] of elements.entries()) {
    if (!targets.has(element)) continue;
    const tag = tags[index];
    if (tag.empty || tag.startTagEnd === tag.closeFrom) empty++;
    else if (losesXmlContext(element))
      return { kind: "unwrapContext", offset: tag.from };

    attributes += element.attributes.length;
    edits.push({ from: tag.from, to: tag.startTagEnd, text: "" });
    if (!tag.empty) edits.push({ from: tag.closeFrom, to: tag.to, text: "" });
    if (edits.length > maxEdits) return { kind: "editLimit" };
  }
  edits.sort((left, right) => left.from - right.from);
  return { kind: "edits", edits, attributes, empty };
}
