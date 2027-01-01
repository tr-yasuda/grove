import { parseXmlDocument, type Document, type Element } from "slimdom";
import { xmlTagRanges } from "./xmlTagRanges.ts";
import { prepareXmlAttributeEdit, XMLNS_NAMESPACE } from "./xmlAttributes.ts";
import { prepareXmlChildInsertion } from "./xmlChild.ts";
import {
  MAX_XML_EDIT_VALUE_CHARS,
  MAX_XML_EDIT_SOURCE_CHARS,
  type XmlEditRequest,
  type XmlEditResult,
  type TextEdit,
} from "./xmlEditRequest.ts";

// Monaco collapses 1,000 granular edits into one operation which can move bookmarks.
const MAX_XML_EDITS = 512;

function sameName(left: Element, right: Element) {
  return (
    left.localName === right.localName &&
    left.namespaceURI === right.namespaceURI
  );
}

export function analyzeXmlEdit({
  source,
  cursor,
  edit,
}: XmlEditRequest): XmlEditResult {
  if (source.length > MAX_XML_EDIT_SOURCE_CHARS) return { kind: "sourceLimit" };
  if (edit && edit.value.length > MAX_XML_EDIT_VALUE_CHARS)
    return { kind: "valueLimit" };
  // slimdom uses XML 1.0 line-end normalization for 1.1 declarations too.
  const version =
    /^\uFEFF?<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(["'])(1\.[0-9]+)\1/u.exec(
      source,
    )?.[2];
  if (version && version !== "1.0") return { kind: "version" };
  const ranges = xmlTagRanges(source, cursor);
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

  const makePatch =
    edit.operation === "child"
      ? prepareXmlChildInsertion(document, anchor, edit)
      : prepareXmlAttributeEdit(document, anchor, edit);
  if (typeof makePatch === "string") return { kind: makePatch };

  const targets = new Set(edit.siblings ? siblings : [anchor]);
  const edits: TextEdit[] = [];
  let outputLength = source.length;
  let skippedExisting = 0;
  for (const [index, element] of elements.entries()) {
    if (!targets.has(element)) continue;
    const patch = makePatch(element, ranges.tags[index]);
    if (patch === "syntax") return { kind: patch };
    if (!patch) {
      if (edit.operation === "child") skippedExisting++;
      continue;
    }
    edits.push(patch);
    outputLength += patch.text.length - (patch.to - patch.from);
    if (edits.length > MAX_XML_EDITS) return { kind: "editLimit" };
  }
  if (edits.length === 0)
    return { kind: edit.operation === "child" ? "childExists" : "noChange" };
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
  return edit.operation === "child"
    ? { kind: "preview", replacement, edits, skippedExisting }
    : { kind: "preview", replacement, edits };
}
