import {
  Comment,
  Element,
  ProcessingInstruction,
  Text,
  type Document,
  type Node,
} from "slimdom";
import type { XmlTagRange } from "./xmlTagRanges.ts";

type Frame = {
  node: Document | Element;
  nextChild: Node | null;
  tag?: XmlTagRange;
};

const xmlSpace = /[ \t\r\n]/u;

function attributeAtCursor(
  text: string,
  cursor: number,
  tag: XmlTagRange,
  element: Element,
) {
  for (const [name, range] of tag.attributes) {
    if (cursor < range.from || cursor >= range.to) continue;
    // XML editing includes the preceding space in the removable attribute range.
    let nameStart = range.from;
    while (xmlSpace.test(text[nameStart] ?? "")) nameStart++;
    if (cursor < nameStart) break;
    const attribute = element.getAttributeNode(name);
    if (!attribute) return "unverified";
    return name === "xmlns" || attribute.prefix === "xmlns"
      ? undefined
      : attribute;
  }
  return element;
}

function textRunEnd(text: string, from: number) {
  // slimdom joins adjacent character data and CDATA with treatCDataAsText.
  let end = from;
  while (true) {
    const markup = text.indexOf("<", end);
    if (markup === -1) return text.length;
    if (!text.startsWith("<![CDATA[", markup)) return markup;
    const close = text.indexOf("]]>", markup + 9);
    if (close === -1) return -1;
    end = close + 3;
  }
}

export function xmlNodeAtCursor(
  text: string,
  cursor: number,
  document: Document,
  tags: readonly XmlTagRange[],
): Node | "unverified" | undefined {
  const frames: Frame[] = [{ node: document, nextChild: document.firstChild }];
  let tagIndex = 0;
  let target: Node | undefined;
  for (let offset = text.startsWith("\uFEFF") ? 1 : 0; offset < text.length;) {
    const frame = frames[frames.length - 1];
    const child = frame.nextChild;
    const tag = tags[tagIndex];

    if (tag?.from === offset) {
      if (!(child instanceof Element) || child.tagName !== tag.name)
        return "unverified";
      const openEnd = text.indexOf(">", tag.insertAt) + 1;
      if (openEnd <= offset) return "unverified";
      if (offset <= cursor && cursor < openEnd) {
        const selected = attributeAtCursor(text, cursor, tag, child);
        if (selected === "unverified") return selected;
        target = selected;
      }
      frame.nextChild = child.nextSibling;
      if (!tag.empty)
        frames.push({ node: child, nextChild: child.firstChild, tag });
      else if (child.firstChild) return "unverified";
      tagIndex++;
      offset = openEnd;
      continue;
    }

    if (frame.tag?.closeFrom === offset) {
      if (child) return "unverified";
      if (offset <= cursor && cursor < frame.tag.to) target = frame.node;
      offset = frame.tag.to;
      frames.pop();
      continue;
    }

    if (!text.startsWith("<", offset) || text.startsWith("<![CDATA[", offset)) {
      const end = textRunEnd(text, offset);
      if (end <= offset) return "unverified";
      if (frame.tag) {
        if (!(child instanceof Text)) return "unverified";
        if (offset <= cursor && cursor < end) target = child;
        frame.nextChild = child.nextSibling;
      }
      offset = end;
      continue;
    }

    const comment = text.startsWith("<!--", offset);
    if (!comment && !text.startsWith("<?", offset)) return "unverified";
    const terminator = comment ? "-->" : "?>";
    const close = text.indexOf(terminator, offset + (comment ? 4 : 2));
    if (close === -1) return "unverified";
    const end = close + terminator.length;
    const declaration =
      !comment &&
      text.startsWith("<?xml", offset) &&
      xmlSpace.test(text[offset + 5] ?? "");
    if (!declaration) {
      if (comment) {
        if (!(child instanceof Comment)) return "unverified";
      } else {
        if (
          !(child instanceof ProcessingInstruction) ||
          !text.startsWith(child.target, offset + 2)
        ) {
          return "unverified";
        }
        const targetEnd = offset + 2 + child.target.length;
        if (targetEnd !== close && !xmlSpace.test(text[targetEnd] ?? "")) {
          return "unverified";
        }
      }
      if (offset <= cursor && cursor < end) target = child;
      frame.nextChild = child.nextSibling;
    }
    offset = end;
  }
  return frames.length === 1 && !frames[0].nextChild && tagIndex === tags.length
    ? target
    : "unverified";
}
