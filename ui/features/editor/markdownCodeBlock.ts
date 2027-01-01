import { markdownStartLine } from "../preview/markdownStartLine.ts";
import { Parser, walkTokens, type TokensList, type Token } from "marked";
import { parseFragment, serialize } from "parse5";
import { markdownBlocks } from "../preview/markdownBlocks.ts";
import {
  TableCellLimitError,
  TableParsingLimitError,
} from "../preview/markdownTableLimit.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";
import type {
  CodeBlockRequest,
  CodeBlockResult,
} from "./markdownCodeBlockRequest.ts";

const maxDocumentCodeUnits = 512 * 1024;
const languageName = /^[A-Za-z0-9][A-Za-z0-9+_.#-]{0,63}$/u;
const backtickRun = /`+/gu;

function normalizeLineEndings(text: string) {
  return text.replace(/\r\n?/gu, "\n");
}

function parsedMarkdown(source: string) {
  // Without a final delimiter Marked can attach a whitespace-only last line to a paragraph.
  const { tokens, offsets } = markdownBlocks(
    source.endsWith("\n") ? source : source + "\n",
    true,
    new BoundedTableTokenizer(),
  );
  const blocks = tokens.flatMap((token, index) => {
    if (token.type === "space") return [];
    const from = offsets[index];
    let end = token.raw.length;
    while (token.raw[end - 1] === "\n") end--;
    const raw = token.raw.slice(0, end);
    return [{ token, index, from, to: from + raw.length, raw }];
  });
  return { tokens, blocks };
}

type Block = ReturnType<typeof parsedMarkdown>["blocks"][number];

function sameBlocks(before: Block[], after: Block[], offsetChange: number) {
  return (
    before.length === after.length &&
    before.every(
      (block, index) =>
        block.from + offsetChange === after[index].from &&
        JSON.stringify({ ...block.token, raw: block.raw }) ===
          JSON.stringify({ ...after[index].token, raw: after[index].raw }),
    )
  );
}

function containsHtml(tokens: Token[]) {
  let found = false;
  walkTokens(tokens, (token) => {
    if (token.type === "html") found = true;
  });
  return found;
}

function htmlOutside(
  tokens: TokensList,
  start: number,
  end: number,
  marker: string,
) {
  const opening = "start-" + marker;
  const closing = "end-" + marker;
  const fragment = parseFragment(
    Parser.parse(tokens.slice(0, start)) +
      "<!--" +
      opening +
      "-->" +
      Parser.parse(tokens.slice(start, end)) +
      "<!--" +
      closing +
      "-->" +
      Parser.parse(tokens.slice(end)),
  );
  const from = fragment.childNodes.findIndex(
    (node) => "data" in node && node.data === opening,
  );
  const to = fragment.childNodes.findIndex(
    (node) => "data" in node && node.data === closing,
  );
  if (from < 0 || to <= from) return;
  fragment.childNodes.splice(from, to - from + 1);
  return serialize(fragment);
}

function preservesStructure(
  source: string,
  from: number,
  to: number,
  fencedCode: string,
) {
  const lines = source.split("\n");
  const metadataEnd = markdownStartLine(lines);
  const metadataLength =
    metadataEnd === 0 ? 0 : lines.slice(0, metadataEnd).join("\n").length + 1;
  if (from < metadataLength) return false;

  const before = parsedMarkdown(source);
  const preceding = before.blocks.filter((block) => block.to <= from);
  const following = before.blocks.filter((block) => block.from >= to);
  const enclosed = before.blocks.slice(
    preceding.length,
    before.blocks.length - following.length,
  );
  if (enclosed.some((block) => block.from < from || block.to > to))
    return false;

  const after = parsedMarkdown(
    source.slice(0, from) + fencedCode + source.slice(to),
  );
  const target = after.blocks[preceding.length];
  if (
    !target ||
    target.from !== from ||
    target.token.type !== "code" ||
    target.raw !== fencedCode ||
    JSON.stringify(before.tokens.links) !==
      JSON.stringify(after.tokens.links) ||
    !sameBlocks(preceding, after.blocks.slice(0, preceding.length), 0) ||
    !sameBlocks(
      following,
      after.blocks.slice(preceding.length + 1),
      fencedCode.length - (to - from),
    )
  )
    return false;

  if (!containsHtml(before.tokens)) return true;
  // Raw HTML can restyle other blocks even when their Markdown tokens are identical.
  const marker = crypto.randomUUID();
  const beforeStart =
    enclosed[0]?.index ?? following[0]?.index ?? before.tokens.length;
  const beforeEnd = (enclosed.at(-1)?.index ?? beforeStart - 1) + 1;
  const beforeHtml = htmlOutside(before.tokens, beforeStart, beforeEnd, marker);
  return (
    beforeHtml !== undefined &&
    beforeHtml ===
      htmlOutside(after.tokens, target.index, target.index + 1, marker)
  );
}

export function planMarkdownCodeBlock({
  text,
  start,
  end,
  language,
}: CodeBlockRequest): CodeBlockResult {
  if (text.length > maxDocumentCodeUnits) return { kind: "limit" };
  if (language && !languageName.test(language)) return { kind: "language" };
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > text.length
  )
    return { kind: "outside" };

  const empty = start === end;
  const from = start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1;
  const nextLine = text.indexOf("\n", empty ? start : end - 1);
  const to =
    nextLine < 0 ? text.length : nextLine - Number(text[nextLine - 1] === "\r");
  const selectedText = text.slice(from, to);
  if (empty && !/^[ \t]*$/u.test(selectedText)) return { kind: "outside" };

  const body = empty ? "" : selectedText;
  let fenceLength = 3;
  for (const run of body.matchAll(backtickRun))
    fenceLength = Math.max(fenceLength, run[0].length + 1);
  const fence = "`".repeat(fenceLength);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const opening = fence + language + eol;
  const replacement = opening + body + eol + fence;
  if (
    text.length - selectedText.length + replacement.length >
    maxDocumentCodeUnits
  )
    return { kind: "limit" };

  const source = normalizeLineEndings(text);
  const normalizedFrom = normalizeLineEndings(text.slice(0, from)).length;
  try {
    if (
      !preservesStructure(
        source,
        normalizedFrom,
        normalizedFrom + normalizeLineEndings(selectedText).length,
        normalizeLineEndings(replacement),
      )
    )
      return { kind: "outside" };
  } catch (error) {
    if (
      error instanceof TableCellLimitError ||
      error instanceof TableParsingLimitError
    )
      return { kind: "limit" };
    throw error;
  }
  return {
    kind: "edit",
    from,
    to,
    replacement,
    cursor: from + opening.length,
  };
}
