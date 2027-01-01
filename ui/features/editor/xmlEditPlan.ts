import { parseXmlDocument, type Document, type Element } from "slimdom";
import { xmlTagRanges } from "./xmlTagRanges.ts";
import { prepareXmlAttributeEdit, XMLNS_NAMESPACE } from "./xmlAttributes.ts";
import { prepareXmlChildInsertion } from "./xmlChild.ts";
import { prepareXmlWrap } from "./xmlWrap.ts";
import { planXmlUnwrap } from "./xmlUnwrap.ts";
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
  inspectUnwrap,
  edit,
}: XmlEditRequest): XmlEditResult {
  if (source.length > MAX_XML_EDIT_SOURCE_CHARS) return { kind: "sourceLimit" };
  if (edit && "value" in edit && edit.value.length > MAX_XML_EDIT_VALUE_CHARS)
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

  if (!ranges.target) return { kind: "cursor" };
  const anchor = elements[ranges.tags.indexOf(ranges.target)];
  if ((inspectUnwrap || edit?.operation === "unwrap") && !anchor.parentElement)
    return { kind: "unwrapRoot" };
  const siblings = anchor.parentElement?.children.filter((element) =>
    sameName(element, anchor),
  ) ?? [anchor];
  const rootExcluded = sameName(elements[0], anchor);
  const fileTargets =
    inspectUnwrap || (edit?.operation === "unwrap" && edit.scope === "file")
      ? elements.filter(
          (element, index) => index !== 0 && sameName(element, anchor),
        )
      : [];
  if (!edit) {
    return {
      kind: "target",
      element: anchor.tagName,
      attributes: inspectUnwrap
        ? []
        : anchor.attributes
            .filter((attribute) => attribute.namespaceURI !== XMLNS_NAMESPACE)
            .map(({ name, value }) => ({ name, value })),
      hasSiblings: siblings.length > 1,
      ...(inspectUnwrap
        ? {
            unwrap: {
              siblings: siblings.length,
              file: fileTargets.length,
              rootExcluded,
            },
          }
        : {}),
      ...(!anchor.parentElement ? { isRoot: true } : {}),
    };
  }

  if (edit.operation === "unwrap") {
    const targets =
      edit.scope === "file"
        ? fileTargets
        : edit.scope === "siblings"
          ? siblings
          : [anchor];
    const plan = planXmlUnwrap(
      elements,
      ranges.tags,
      new Set(targets),
      MAX_XML_EDITS,
    );
    if (plan.kind === "editLimit") return plan;
    if (plan.kind === "unwrapContext") {
      const line = source.slice(0, plan.offset).split(/\r\n|[\r\n]/u).length;
      return { kind: "unwrapContext", line };
    }
    const { edits, attributes, empty } = plan;
    const replacement = validatedXmlReplacement(source, edits);
    if (replacement === undefined) return { kind: "output" };
    return {
      kind: "preview",
      replacement,
      edits,
      unwrap: {
        count: targets.length,
        attributes,
        empty,
        rootExcluded: edit.scope === "file" && rootExcluded,
      },
    };
  }

  const makePatch =
    edit.operation === "child"
      ? prepareXmlChildInsertion(document, anchor, edit)
      : edit.operation === "wrap"
        ? prepareXmlWrap(document, anchor, edit)
        : prepareXmlAttributeEdit(document, anchor, edit);
  if (typeof makePatch === "string") return { kind: makePatch };

  const targets = new Set(edit.siblings ? siblings : [anchor]);
  const edits: TextEdit[] = [];
  let outputLength = source.length;
  let skippedExisting = 0;
  for (const [index, element] of elements.entries()) {
    if (!targets.has(element)) continue;
    const patch = makePatch(element, ranges.tags[index]);
    if (typeof patch === "string") return { kind: patch };
    if (!patch) {
      if (edit.operation === "child") skippedExisting++;
      continue;
    }
    const patches = Array.isArray(patch) ? patch : [patch];
    for (const { from, to, text } of patches) {
      const previous = edits.at(-1);
      if (from === to && previous?.from === from && previous.to === to)
        previous.text += text;
      else edits.push({ from, to, text });
      outputLength += text.length - (to - from);
    }
    if (edits.length > MAX_XML_EDITS) return { kind: "editLimit" };
  }
  if (edits.length === 0)
    return { kind: edit.operation === "child" ? "childExists" : "noChange" };
  if (outputLength > MAX_XML_EDIT_SOURCE_CHARS) return { kind: "sourceLimit" };

  const replacement = validatedXmlReplacement(source, edits);
  if (replacement === undefined) return { kind: "output" };
  if (edit.operation === "child")
    return { kind: "preview", replacement, edits, skippedExisting };
  if (edit.operation === "wrap")
    return { kind: "preview", replacement, edits, wrappedCount: targets.size };
  return { kind: "preview", replacement, edits };
}

function validatedXmlReplacement(source: string, edits: TextEdit[]) {
  let end = 0;
  const parts: string[] = [];
  for (const { from, to, text } of edits) {
    if (from < end || to < from) return;
    parts.push(source.slice(end, from), text);
    end = to;
  }
  parts.push(source.slice(end));
  const replacement = parts.join("");
  try {
    parseXmlDocument(replacement);
  } catch {
    return;
  }
  return replacement;
}
