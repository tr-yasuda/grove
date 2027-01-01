import { markdownStartLine } from "../preview/markdownStartLine.ts";
import {
  Parser,
  Renderer,
  walkTokens,
  type Token,
  type Tokens,
  type TokensList,
} from "marked";
import { parseFragment, serialize, type DefaultTreeAdapterTypes } from "parse5";
import { markdownBlocks } from "../preview/markdownBlocks.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";

export type MarkdownHeadingLevelEdit = {
  first: number;
  last: number;
  before: string;
  after: string;
  previousLevel: number;
};

const atxMarker = /^( {0,3})#{1,6}(?=[ \t]|$)/u;

function blockText(token: Token) {
  let end = token.raw.length;
  while (token.raw[end - 1] === "\n") end--;
  return token.raw.slice(0, end);
}

function parse(text: string) {
  const { tokens, offsets } = markdownBlocks(
    text,
    true,
    new BoundedTableTokenizer(),
  );
  const blocks = tokens
    .map((token, index) => ({ token, start: offsets[index] }))
    .filter(({ token }) => token.type !== "space");
  return { tokens, blocks };
}

function trimTrailingSpace(text: string) {
  let end = text.length;
  while (text[end - 1] === " " || text[end - 1] === "\t") end--;
  return text.slice(0, end);
}

function isTextBlock(token: Token): token is Tokens.Heading | Tokens.Paragraph {
  return (
    (token.type === "paragraph" || token.type === "heading") &&
    typeof token.text === "string" &&
    Array.isArray(token.tokens)
  );
}

// ATX では区切りの両端で全角空白や非改行スペースまで取り除かれる。
function preserveEdgeSpaces(line: string) {
  const body = trimTrailingSpace(line);
  const tail = line.slice(body.length);
  return (
    body.replace(
      /^[^\S \t]|[^\S \t]$/gu,
      (space) => `&#${space.charCodeAt(0)};`,
    ) + tail
  );
}

function bodyHtml(token: Tokens.Heading | Tokens.Paragraph) {
  return trimTrailingSpace(Parser.parseInline(token.tokens));
}

function hasRawHtml(tokens: TokensList) {
  if (!tokens.some((token) => token.raw.includes("<"))) return false;
  let found = false;
  walkTokens(tokens, (token) => {
    if (token.type === "html") found = true;
  });
  return found;
}

function htmlWithNeutralTarget(
  tokens: TokensList,
  target: Token,
  marker: string,
) {
  const renderer = new Renderer();
  const { heading, paragraph } = renderer;
  function mark(token: Token, output: string) {
    return token === target
      ? output.replace(/^<(h[1-6]|p)>/u, `<$1 data-grove-format="${marker}">`)
      : output;
  }
  renderer.heading = (token) => mark(token, heading.call(renderer, token));
  renderer.paragraph = (token) => mark(token, paragraph.call(renderer, token));

  // 閉じていない HTML があると、ブラウザーが見出しや段落を分割したり取り除いたりする。
  function normalizeTarget(
    parent: DefaultTreeAdapterTypes.ParentNode,
  ): boolean {
    for (const child of parent.childNodes) {
      if (!("childNodes" in child)) continue;
      const attribute = child.attrs.findIndex(
        ({ name, value }) => name === "data-grove-format" && value === marker,
      );
      if (attribute >= 0) {
        child.attrs.splice(attribute, 1);
        child.nodeName = child.tagName = "div";
        const last = child.childNodes.at(-1);
        if (last && "value" in last) last.value = trimTrailingSpace(last.value);
        return true;
      }
      if (normalizeTarget(child)) return true;
    }
    return false;
  }

  const document = parseFragment(Parser.parse(tokens, { renderer }));
  if (normalizeTarget(document)) return serialize(document);
}

export function markdownHeadingLevel(
  text: string,
  first: number,
  last: number,
  level: number,
): MarkdownHeadingLevelEdit {
  const lines = text.split("\n");
  const metadataEnd = markdownStartLine(lines);
  if (
    ![first, last, level].every(Number.isInteger) ||
    first <= metadataEnd ||
    first > last ||
    last > lines.length ||
    level < 0 ||
    level > 6 ||
    text.includes("\r")
  )
    throw Error("structure");

  const firstOffset =
    lines.slice(0, first - 1).join("\n").length + Number(first > 1);
  const lastOffset =
    firstOffset + lines.slice(first - 1, last).join("\n").length;
  const original = parse(text);
  const targetIndex = original.blocks.findIndex(
    ({ token, start }) =>
      start <= firstOffset && lastOffset <= start + blockText(token).length,
  );
  const block = original.blocks[targetIndex];
  if (!block || !isTextBlock(block.token)) throw Error("structure");

  const { token, start } = block;
  const before = blockText(token);
  const end = start + before.length;
  const targetFirst = text.slice(0, start).split("\n").length;
  const targetLast = targetFirst + before.split("\n").length - 1;
  const previousLevel = token.type === "heading" ? token.depth : 0;
  if (
    targetFirst <= metadataEnd ||
    (start !== 0 && text[start - 1] !== "\n") ||
    (end !== text.length && text[end] !== "\n") ||
    text.slice(start, end) !== before ||
    targetLast > targetFirst + (previousLevel ? 1 : 0)
  )
    throw Error("structure");

  const edit = { first: targetFirst, last: targetLast, before, previousLevel };
  if (level === previousLevel) return { ...edit, after: before };

  const candidates: { body: string; leading: string; trailing: string }[] = [];
  if (level === 0) {
    candidates.push({ body: token.text, leading: "", trailing: "" });
    const needsLeadingSpace =
      targetFirst > 1 && /[^ \t]/u.test(lines[targetFirst - 2]);
    const needsTrailingSpace =
      targetLast < lines.length && /[^ \t]/u.test(lines[targetLast]);
    if (needsLeadingSpace)
      candidates.push({ body: token.text, leading: "\n", trailing: "" });
    if (needsTrailingSpace)
      candidates.push({ body: token.text, leading: "", trailing: "\n" });
    if (needsLeadingSpace && needsTrailingSpace)
      candidates.push({ body: token.text, leading: "\n", trailing: "\n" });
  } else {
    const marker = atxMarker.exec(before);
    const hashes = "#".repeat(level);
    if (marker && targetFirst === targetLast) {
      candidates.push({
        body: marker[1] + hashes + before.slice(marker[0].length),
        leading: "",
        trailing: "",
      });
    } else {
      const firstLine = before.split("\n", 1)[0];
      const indent = /^ {0,3}/u.exec(firstLine)?.[0] ?? "";
      const sourceLine = firstLine.slice(indent.length);
      const content = previousLevel
        ? sourceLine
        : preserveEdgeSpaces(sourceLine);
      const body = indent + hashes + " " + content;
      candidates.push({ body, leading: "", trailing: "" });
      if (/(?:^|[ \t])#+[ \t]*$/u.test(firstLine))
        candidates.push({ body: body + " #", leading: "", trailing: "" });
    }
  }

  const links = JSON.stringify(original.tokens.links);
  const inline = bodyHtml(token);
  const marker = hasRawHtml(original.tokens) ? crypto.randomUUID() : undefined;
  const originalHtml = marker
    ? htmlWithNeutralTarget(original.tokens, token, marker)
    : undefined;
  if (marker && originalHtml === undefined) throw Error("structure");
  for (const { body, leading, trailing } of candidates) {
    const after = leading + body + trailing;
    const updatedText = text.slice(0, start) + after + text.slice(end);
    if (markdownStartLine(updatedText.split("\n")) !== metadataEnd) continue;
    const updated = parse(updatedText);
    const updatedBlock = updated.blocks[targetIndex];
    if (
      updatedBlock?.start !== start + leading.length ||
      JSON.stringify(updated.tokens.links) !== links ||
      updated.blocks.length !== original.blocks.length ||
      !updated.blocks.every(({ token: updatedToken }, index) => {
        if (index === targetIndex) return true;
        const originalToken = original.blocks[index].token;
        return (
          updatedToken.type === originalToken.type &&
          blockText(updatedToken) === blockText(originalToken)
        );
      })
    )
      continue;

    const changed = updatedBlock.token;
    if (!isTextBlock(changed)) continue;
    const changedLevel = changed.type === "heading" ? changed.depth : 0;
    if (
      changedLevel === level &&
      blockText(changed) === body &&
      bodyHtml(changed) === inline &&
      (!marker ||
        htmlWithNeutralTarget(updated.tokens, changed, marker) === originalHtml)
    )
      return { ...edit, after };
  }

  throw Error("structure");
}
