import { headingSlugger, headingText } from "../preview/markdownHeadings.ts";
import {
  walkTokens,
  Parser,
  Renderer,
  type Tokens,
  type TokensList,
} from "marked";
import {
  defaultTreeAdapter,
  html,
  parseFragment,
  serialize,
  type DefaultTreeAdapterTypes,
} from "parse5";
import { markdownMetadataEnd } from "../preview/markdownBlocks.ts";
import {
  parseInlineDocument,
  splitsSurrogatePair,
} from "./markdownInlineFormat.ts";
import {
  markdownLinkMarkup,
  matchesMarkdownLinkTarget,
} from "./markdownLinkMarkup.ts";

function fragment(output: string) {
  return parseFragment(
    defaultTreeAdapter.createElement("div", html.NS.HTML, []),
    output,
    {},
  );
}

function headingIds(tokens: TokensList) {
  const slug = headingSlugger();
  const ids: string[] = [];
  walkTokens(tokens, (token) => {
    if (isHeading(token)) ids.push(slug(headingText(token)));
  });
  return JSON.stringify(ids);
}
function isHeading(token: import("marked").Token): token is Tokens.Heading {
  return token.type === "heading";
}

const hiddenElements = new Set([
  "audio",
  "video",
  "iframe",
  "object",
  "embed",
  "script",
  "style",
  "template",
  "textarea",
  "select",
  "title",
  "noscript",
  "svg",
  "math",
  "head",
  "canvas",
  "dialog",
  "details",
  "button",
]);

function hidden(element: DefaultTreeAdapterTypes.Element) {
  return (
    hiddenElements.has(element.tagName) ||
    element.attrs.some(
      (attr) =>
        attr.name === "hidden" ||
        attr.name === "inert" ||
        (attr.name === "aria-hidden" && attr.value.toLowerCase() === "true"),
    )
  );
}

function hasReadableLabel(parent: DefaultTreeAdapterTypes.Element): boolean {
  return parent.childNodes.some((child) => {
    if ("value" in child)
      return /[^\s\p{Default_Ignorable_Code_Point}]/u.test(child.value);
    return "tagName" in child && !hidden(child) && hasReadableLabel(child);
  });
}

function linkElement(
  parent: DefaultTreeAdapterTypes.ParentNode,
  marker: string,
): DefaultTreeAdapterTypes.Element | undefined {
  for (const child of parent.childNodes) {
    if (!("tagName" in child) || hidden(child)) continue;
    if (
      child.tagName === "a" &&
      child.attrs.some(
        ({ name, value }) => name === "data-grove-insert" && value === marker,
      )
    )
      return child;
    const result = linkElement(child, marker);
    if (result) return result;
  }
}

// Compare the rendered surroundings after removing just the newly created link.
// Inline HTML can otherwise swallow the link even when Marked parsed it.
function onlyAddsLink(
  before: TokensList,
  after: TokensList,
  probe: TokensList,
  markup: string,
  marker: string,
  destination: string,
  title: string,
  selected: boolean,
) {
  if (JSON.stringify(before.links) !== JSON.stringify(after.links))
    return false;
  const renderer = new Renderer();
  const original = renderer.link;

  let count = 0;
  renderer.link = function (token: Tokens.Link) {
    if (token.raw !== markup && token.raw !== markup.replaceAll("\\|", "|"))
      return original.call(this, token);
    if (!matchesMarkdownLinkTarget(token, destination, marker + title))
      return original.call(this, token);
    count++;
    return original
      .call(this, {
        ...token,
        title: token.title?.slice(marker.length) || null,
      })
      .replace("<a ", `<a data-grove-insert="${marker}" `);
  };
  // Distinguish the inserted link even when the document repeats the same markup.
  const candidateHtml = Parser.parse(probe, { renderer });
  if (
    candidateHtml.replace(` data-grove-insert="${marker}"`, "") !==
    Parser.parse(after)
  )
    return false;
  const candidate = fragment(candidateHtml);
  const link = linkElement(candidate, marker);
  const parent = link?.parentNode;
  if (count !== 1 || !link || !parent) return false;
  if (!hasReadableLabel(link)) throw Error("label");
  const index = parent.childNodes.indexOf(link);
  parent.childNodes.splice(index, 1, ...(selected ? link.childNodes : []));
  const expected = serialize(fragment(Parser.parse(before)));
  if (serialize(candidate) === expected) return true;
  if (
    !selected &&
    "tagName" in parent &&
    parent.parentNode &&
    parent.tagName === "p" &&
    !parent.childNodes.length
  ) {
    const siblings = parent.parentNode.childNodes;
    const position = siblings.indexOf(parent);
    // Marked terminates each paragraph with a line feed outside its closing tag.
    const next = siblings[position + 1];
    siblings.splice(position, 1);
    if (next && "value" in next && next.value.startsWith("\n"))
      next.value = next.value.slice(1);
    return serialize(candidate) === expected;
  }
  return false;
}

export function markdownInsertLink(
  source: string,
  start: number,
  end: number,
  label: string,
  destination: string,
  title: string,
) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > source.length ||
    start > end ||
    splitsSurrogatePair(source, start) ||
    splitsSurrogatePair(source, end)
  )
    throw Error("selection");
  const selection = source.slice(start, end);
  if (/[\n\r]/.test(selection) || (selection && !selection.trim()))
    throw Error("selection");
  const from = start + selection.length - selection.trimStart().length;
  const to = from + selection.trim().length;
  const metadataEnd = markdownMetadataEnd(source.split(/\r\n?|\n/));
  if (
    metadataEnd &&
    source.slice(0, from).split(/\r\n?|\n/).length <= metadataEnd
  )
    throw Error("structure");
  const text = markdownLinkMarkup(
    selection.trim() || label,
    destination,
    title,
  );
  const before = parseInlineDocument(source);
  const after = parseInlineDocument(
    source.slice(0, from) + text + source.slice(to),
  );
  if (headingIds(before) !== headingIds(after)) throw Error("heading");
  const marker = crypto.randomUUID();
  const markedText = markdownLinkMarkup(
    selection.trim() || label,
    destination,
    marker + title,
  );
  const probe = parseInlineDocument(
    source.slice(0, from) + markedText + source.slice(to),
  );
  if (
    !onlyAddsLink(
      before,
      after,
      probe,
      markedText,
      marker,
      destination,
      title,
      !!selection,
    )
  )
    throw Error("structure");
  return { from, to, text, start: from + text.length, end: from + text.length };
}
