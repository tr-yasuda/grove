import { Parser, Renderer, type TokensList } from "marked";
import { parseFragment, serialize, type DefaultTreeAdapterTypes } from "parse5";
import { markdownMetadataEnd } from "../preview/markdownBlocks.ts";
import {
  parseInlineDocument,
  splitsSurrogatePair,
} from "./markdownInlineFormat.ts";
import { markdownImageMarkup } from "./markdownImageMarkup.ts";

export type ImageInsertion = {
  source: string;
  start: number;
  end: number;
  documentPath: string;
  imagePath: string;
  alt: string;
  title: string;
};
type Parent = DefaultTreeAdapterTypes.ParentNode;

const blockedParents = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "code",
  "kbd",
  "samp",
  "button",
  "a",
  "details",
  "script",
  "style",
  "template",
  "noscript",
  "svg",
  "math",
  "head",
  "canvas",
  "audio",
  "video",
  "iframe",
  "object",
  "select",
  "textarea",
  "dialog",
  "title",
]);

// Marked は非表示の HTML の中にある記法も画像として認識する。
function findImage(
  parent: Parent,
  marker: string,
): DefaultTreeAdapterTypes.Element | undefined {
  for (const child of parent.childNodes) {
    if (!("tagName" in child)) continue;
    if (
      child.tagName === "img" &&
      child.attrs.some(
        (attr) => attr.name === "data-grove-image" && attr.value === marker,
      )
    )
      return child;
    if (
      blockedParents.has(child.tagName) ||
      child.attrs.some(
        (a) =>
          a.name === "hidden" ||
          a.name === "inert" ||
          (a.name === "aria-hidden" && a.value.toLowerCase() === "true"),
      )
    )
      continue;
    const image = findImage(child, marker);
    if (image) return image;
  }
}

// 挿入した一枚を元の文字に戻したとき、前後の段落や表も元の表示と一致することを確かめる。
function preservesSurroundings(
  before: TokensList,
  after: TokensList,
  probe: TokensList,
  marked: string,
  markup: string,
  selected: string,
  marker: string,
) {
  if (JSON.stringify(before.links) !== JSON.stringify(after.links))
    return false;
  const renderer = new Renderer();
  const original = renderer.image;
  let count = 0;
  renderer.image = function (token) {
    if (token.raw !== marked || !token.title?.startsWith(marker))
      return original.call(this, token);
    count++;
    const clean = {
      ...token,
      raw: markup,
      title: token.title.slice(marker.length) || null,
    };
    return original
      .call(this, clean)
      .replace(/^<img /, '<img data-grove-image="' + marker + '" ');
  };
  const html = Parser.parse(probe, { renderer });
  if (
    count !== 1 ||
    html.replace(' data-grove-image="' + marker + '"', "") !==
      Parser.parse(after)
  )
    return false;
  const candidate = parseFragment(html);
  const image = findImage(candidate, marker);
  const parent = image?.parentNode;
  if (!image || !parent) return false;
  const index = parent.childNodes.indexOf(image);
  parent.childNodes.splice(index, 1);
  if (selected)
    parent.childNodes.splice(index, 0, {
      nodeName: "#text",
      value: selected,
      parentNode: parent,
    });
  const expected = serialize(parseFragment(Parser.parse(before)));
  if (serialize(candidate) === expected) return true;
  if (
    "tagName" in parent &&
    parent.tagName === "p" &&
    !parent.childNodes.length &&
    parent.parentNode
  ) {
    const siblings = parent.parentNode.childNodes;
    const at = siblings.indexOf(parent);
    siblings.splice(at, 1);
    const next = siblings[at];
    if (next && "value" in next && next.value.startsWith("\n"))
      next.value = next.value.slice(1);
    return serialize(candidate) === expected;
  }
  return false;
}
export function markdownImageEdit({
  source,
  start,
  end,
  documentPath,
  imagePath,
  alt,
  title,
}: ImageInsertion) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > source.length ||
    splitsSurrogatePair(source, start) ||
    splitsSurrogatePair(source, end)
  )
    throw Error("selection");
  const selected = source.slice(start, end);
  if (/[\r\n]/.test(selected)) throw Error("selection");
  const metadata = markdownMetadataEnd(source.split(/\r\n?|\n/));
  if (metadata && source.slice(0, start).split(/\r\n?|\n/).length <= metadata)
    throw Error("structure");
  const text = markdownImageMarkup(documentPath, imagePath, alt, title);
  const marker = crypto.randomUUID();
  const marked = markdownImageMarkup(
    documentPath,
    imagePath,
    alt,
    marker + title,
  );
  const insert = (markup: string) =>
    parseInlineDocument(source.slice(0, start) + markup + source.slice(end));
  if (
    !preservesSurroundings(
      parseInlineDocument(source),
      insert(text),
      insert(marked),
      marked,
      text,
      selected,
      marker,
    )
  )
    throw Error("structure");
  return { from: start, to: end, text };
}
