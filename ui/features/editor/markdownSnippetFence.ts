import { parseDocument, isMap, isSeq } from "yaml";
import {
  markdownBlocks,
  markdownMetadataEnd,
} from "../preview/markdownBlocks.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";
import { markdownSnippetSourceMap } from "./markdownSnippetSourceMap.ts";

type MarkdownSnippetFence = {
  language: "js" | "ts";
  text: string;
  start: number;
  end: number;
} & ReturnType<typeof markdownSnippetSourceMap>;

const openingFence = /^ {0,3}(`{3,}|~{3,})[ \t]*([^ \t]*)/;
const closingFence = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/;

function markdownStartLine(lines: string[]) {
  const metadataEnd = markdownMetadataEnd(lines);
  if (
    metadataEnd === 0 ||
    lines[0].trimEnd() !== "---" ||
    lines[metadataEnd - 1].trimEnd() !== "---"
  )
    return metadataEnd;

  // 冒頭の水平線に続く通常の見出しやコード例を YAML の設定として隠さない。
  const document = parseDocument(lines.slice(1, metadataEnd - 1).join("\n"), {
    prettyErrors: false,
  });
  return !document.errors.length &&
    (isMap(document.contents) || isSeq(document.contents))
    ? metadataEnd
    : 0;
}

export function markdownSnippetFence(
  source: string,
  offset: number,
): MarkdownSnippetFence | undefined {
  if (!Number.isInteger(offset) || offset < 0 || offset > source.length) return;

  const bomLength = Number(source.startsWith("\uFEFF"));
  const unnormalizedOffset = offset - bomLength;
  if (unnormalizedOffset < 0) return;
  // Marked reports offsets after line ending normalization.
  const crlfOffsets: number[] = [];
  let normalizedOffset = unnormalizedOffset;
  const normalized = source
    .slice(bomLength)
    .replace(/\r\n?/g, (lineEnding: string, index: number) => {
      if (lineEnding === "\r\n") {
        if (index + 1 < unnormalizedOffset) normalizedOffset--;
        crlfOffsets.push(index - crlfOffsets.length);
      }
      return "\n";
    });
  function originalOffset(position: number) {
    let original = bomLength + position;
    for (const crlf of crlfOffsets) {
      if (crlf >= position) break;
      original++;
    }
    return original;
  }

  const lines = normalized.split("\n");
  const firstMarkdownLine = markdownStartLine(lines);
  const markdown =
    firstMarkdownLine === 0
      ? normalized
      : lines.slice(firstMarkdownLine).join("\n");
  const markdownStart = normalized.length - markdown.length;
  const cursorInMarkdown = normalizedOffset - markdownStart;
  if (cursorInMarkdown < 0) return;

  const { tokens, offsets } = markdownBlocks(
    markdown,
    true,
    new BoundedTableTokenizer(),
  );
  for (const [index, token] of tokens.entries()) {
    const fenceStart = offsets[index];
    if (
      token.type !== "code" ||
      cursorInMarkdown < fenceStart ||
      cursorInMarkdown >= fenceStart + token.raw.length ||
      (fenceStart !== 0 && markdown[fenceStart - 1] !== "\n") ||
      !markdown.startsWith(token.raw, fenceStart)
    )
      continue;
    const openingLineEnd = token.raw.indexOf("\n");
    if (openingLineEnd < 0) return;
    const opening = openingFence.exec(token.raw.slice(0, openingLineEnd));
    if (!opening) return;
    const languageName = opening[2].toLowerCase();
    let language: MarkdownSnippetFence["language"];
    if (languageName === "js" || languageName === "javascript") language = "js";
    else if (languageName === "ts" || languageName === "typescript")
      language = "ts";
    else return;

    const closing = closingFence.exec(token.raw);
    if (!closing || !closing[1].startsWith(opening[1])) return;

    const start = originalOffset(
      markdownStart + fenceStart + openingLineEnd + 1,
    );
    const end = originalOffset(markdownStart + fenceStart + closing.index);
    if (offset < start || offset > end) return;
    return {
      language,
      text: token.text,
      start,
      end,
      ...markdownSnippetSourceMap(
        source.slice(start, end),
        token.text,
        offset - start,
      ),
    };
  }
}
