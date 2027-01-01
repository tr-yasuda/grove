import { markdownStartLine } from "../preview/markdownStartLine.ts";
import { walkTokens, type Token, type Tokens } from "marked";
import { markdownBlocks } from "../preview/markdownBlocks.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";
import { wrapMarkdownText } from "./wrapMarkdownText.ts";

function isParagraph(token: Token | undefined): token is Tokens.Paragraph {
  return (
    token?.type === "paragraph" &&
    typeof token.text === "string" &&
    Array.isArray(token.tokens)
  );
}

function isPlainText(token: Token) {
  return token.type === "text" && !token.escaped;
}

function protectedInlineRanges(source: string, paragraph: Tokens.Paragraph) {
  const inlineLines = paragraph.text.split("\n");
  const sourceLines = source.split("\n");
  if (
    sourceLines.length !== inlineLines.length ||
    paragraph.tokens.map((token) => token.raw).join("") !== paragraph.text
  )
    throw Error("structure");

  // Marked は行頭の字下げを除いてからインライン要素を解析する。
  const sourcePositions = new Uint32Array(paragraph.text.length);
  let sourceOffset = 0;
  let inlineOffset = 0;
  for (const [index, sourceLine] of sourceLines.entries()) {
    const inlineLine = inlineLines[index];
    const indent = sourceLine.length - inlineLine.length;
    if (
      !sourceLine.endsWith(inlineLine) ||
      !/^[ \t]*$/.test(sourceLine.slice(0, indent))
    )
      throw Error("structure");
    const end = sourceLine.length + Number(index + 1 < sourceLines.length);
    for (let column = indent; column < end; column++)
      sourcePositions[inlineOffset++] = sourceOffset + column;
    sourceOffset += sourceLine.length + 1;
  }

  walkTokens(paragraph.tokens, (token) => {
    if (token.type === "html") throw Error("structure");
  });

  const ranges: { start: number; end: number }[] = [];
  let tokenOffset = 0;
  for (const token of paragraph.tokens) {
    const nextOffset = tokenOffset + token.raw.length;
    if (nextOffset > tokenOffset && !isPlainText(token))
      ranges.push({
        start: sourcePositions[tokenOffset],
        end: sourcePositions[nextOffset - 1] + 1,
      });
    tokenOffset = nextOffset;
  }
  return ranges;
}

function inlineMeaning(tokens: Token[]) {
  return JSON.stringify(
    tokens.map((token) =>
      isPlainText(token) ? token.raw.replaceAll("\n", " ") : token,
    ),
  );
}

export function markdownFillParagraph(
  text: string,
  line: number,
  width: number,
  tabSize = 4,
) {
  const lines = text.split(/\r\n?|\n/);
  const metadataEnd = markdownStartLine(lines);
  if (
    !Number.isInteger(line) ||
    line <= metadataEnd ||
    line > lines.length ||
    !Number.isInteger(width) ||
    width < 10 ||
    width > 240
  )
    throw Error("structure");

  const source = lines.slice(metadataEnd).join("\n");
  const cursorOffset =
    lines.slice(metadataEnd, line - 1).join("\n").length +
    Number(line > metadataEnd + 1);
  const { tokens, offsets } = markdownBlocks(
    source,
    true,
    new BoundedTableTokenizer(),
  );
  const index = tokens.findIndex(
    (token, i) =>
      token.type === "paragraph" &&
      offsets[i] <= cursorOffset &&
      cursorOffset < offsets[i] + token.raw.length,
  );
  const paragraph = tokens[index];
  const start = offsets[index];
  if (!isParagraph(paragraph) || (start > 0 && source[start - 1] !== "\n"))
    throw Error("structure");

  const before = paragraph.raw.replace(/\n+$/, "");
  const end = start + before.length;
  if (
    cursorOffset >= end ||
    !source.startsWith(before, start) ||
    (end < source.length && source[end] !== "\n")
  )
    throw Error("structure");

  const first = metadataEnd + source.slice(0, start).split("\n").length;
  const last = first + before.split("\n").length - 1;
  const after = wrapMarkdownText(
    before,
    width,
    protectedInlineRanges(before, paragraph),
    tabSize,
  );
  if (before !== after) {
    const updatedSource = source.slice(0, start) + after + source.slice(end);
    if (!metadataEnd && markdownStartLine(updatedSource.split("\n")) !== 0)
      throw Error("structure");
    const updated = markdownBlocks(
      updatedSource,
      true,
      new BoundedTableTokenizer(),
    );
    const nextParagraph = updated.tokens[index];
    if (
      !isParagraph(nextParagraph) ||
      inlineMeaning(paragraph.tokens) !== inlineMeaning(nextParagraph.tokens) ||
      updated.offsets[index] !== start ||
      updated.tokens.length !== tokens.length ||
      tokens.some((token, i) => {
        const next = updated.tokens[i];
        const expected =
          i === index ? after + paragraph.raw.slice(before.length) : token.raw;
        return next.type !== token.type || next.raw !== expected;
      })
    )
      throw Error("structure");
  }
  return { first, last, before, after };
}
