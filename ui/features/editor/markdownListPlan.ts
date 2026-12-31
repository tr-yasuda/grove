import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";
import type { Token, Tokens } from "marked";
import {
  markdownBlocks,
  markdownMetadataEnd,
} from "../preview/markdownBlocks.ts";

type MarkdownListStyle = "sequential" | "repeat";
type MarkdownListEdit = { line: number; before: string; after: string };
type MarkdownListPlan = { start: number; items: MarkdownListEdit[] };
type ItemRows = { line: number; rowCount: number };

const orderedMarker = /^( {0,3})(\d{1,9})([.)])(?=[ \t]|$)/;
const maximumListNumber = 999_999_999;
const tabWidth = 4;

function isOrderedList(
  token: Token | undefined,
): token is Tokens.List & { start: number } {
  return (
    token?.type === "list" && token.ordered && typeof token.start === "number"
  );
}

export function listItemRows(
  list: Tokens.List,
  source: string,
  listOffset: number,
  firstLine: number,
): ItemRows[] | undefined {
  if (
    (listOffset !== 0 && source[listOffset - 1] !== "\n") ||
    !source.startsWith(list.raw, listOffset)
  )
    return;

  const rows: ItemRows[] = [];
  let line = firstLine;
  let offset = listOffset;
  for (const [index, item] of list.items.entries()) {
    const endsAtLineBreak = item.raw.endsWith("\n");
    if (
      (!endsAtLineBreak && index < list.items.length - 1) ||
      !source.startsWith(item.raw, offset)
    )
      return;
    const rowCount = item.raw.split("\n").length - Number(endsAtLineBreak);
    rows.push({ line, rowCount });
    offset += item.raw.length;
    line += rowCount;
  }
  const listEnd = listOffset + list.raw.length;
  // Marked can include trailing line breaks in the list token after trimming them from its last item.
  if (offset <= listEnd && /^[ \t\n]*$/.test(source.slice(offset, listEnd)))
    return rows;
}

function indentationColumn(whitespace: string, initialColumn = 0) {
  let column = initialColumn;
  for (const character of whitespace)
    column += character === "\t" ? tabWidth - (column % tabWidth) : 1;
  return column;
}

export function replaceListMarker(
  before: string,
  previousMarker: string,
  updatedMarker: string,
  contentPrefix = "",
) {
  const suffix = before.slice(previousMarker.length);
  const separator = /^[ \t]*/.exec(suffix)?.[0] ?? "";
  const separatorWidth =
    indentationColumn(separator, previousMarker.length) - previousMarker.length;
  // CommonMark uses one space of padding for empty items and for bodies starting with indented code.
  const padding =
    separatorWidth > 4 || separator.length === suffix.length
      ? 1
      : separatorWidth;
  const newWidth =
    indentationColumn(separator, updatedMarker.length) - updatedMarker.length;
  const gap =
    newWidth === separatorWidth ? separator : " ".repeat(separatorWidth);
  return {
    after: updatedMarker + gap + contentPrefix + suffix.slice(separator.length),
    previousIndent: previousMarker.length + padding,
    updatedIndent: updatedMarker.length + padding,
  };
}

export function reindentContinuation(line: string, from: number, to: number) {
  const leadingSpace = /^[ \t]*/.exec(line)?.[0] ?? "";
  const indentation = indentationColumn(leadingSpace);
  if (leadingSpace.length === line.length && indentation <= from)
    return indentation <= to ? line : " ".repeat(to);
  // A lazy continuation keeps the original whitespace as text. A shorter
  // marker may consume it as padding, so add the padding separately.
  if (indentation < from)
    return indentation < to ? line : " ".repeat(to) + line;

  return " ".repeat(to + indentation - from) + line.slice(leadingSpace.length);
}

export function markdownListPlan(
  source: string,
  line: number,
  style: MarkdownListStyle,
  requestedStart?: number,
): MarkdownListPlan {
  const lines = source.split(/\r\n?|\n/);
  const metadataEnd = markdownMetadataEnd(lines);
  if (!Number.isInteger(line) || line <= metadataEnd || line > lines.length)
    throw Error("position");

  const normalized = lines.join("\n");
  const selectedOffset =
    lines.slice(0, line - 1).join("\n").length + Number(line > 1);
  const { tokens, offsets } = markdownBlocks(
    normalized,
    true,
    new BoundedTableTokenizer(),
  );
  const listIndex = tokens.findIndex(
    (token, index) =>
      isOrderedList(token) &&
      offsets[index] <= selectedOffset &&
      selectedOffset < offsets[index] + token.raw.length,
  );
  const list = tokens[listIndex];
  if (!isOrderedList(list)) throw Error("position");

  const listOffset = offsets[listIndex];
  const firstLine = normalized.slice(0, listOffset).split("\n").length;
  if (firstLine <= metadataEnd) throw Error("position");
  const rows = listItemRows(list, normalized, listOffset, firstLine);
  if (!rows?.some((item) => item.line === line)) throw Error("position");

  const start = requestedStart ?? list.start;
  const last = style === "repeat" ? start : start + rows.length - 1;
  if (!Number.isInteger(start) || start < 0 || last > maximumListNumber)
    throw Error("range");

  const items: MarkdownListEdit[] = [];
  for (const [index, row] of rows.entries()) {
    const before = lines[row.line - 1];
    const number = style === "repeat" ? start : start + index;
    const marker = orderedMarker.exec(before);
    if (!marker) throw Error("position");
    const { after, previousIndent, updatedIndent } = replaceListMarker(
      before,
      marker[0],
      `${marker[1]}${number}${marker[3]}`,
    );
    items.push({ line: row.line, before, after });
    if (previousIndent === updatedIndent) continue;
    for (
      let continuation = row.line + 1;
      continuation < row.line + row.rowCount;
      continuation++
    ) {
      const before = lines[continuation - 1];
      const after = reindentContinuation(before, previousIndent, updatedIndent);
      if (after === before) continue;
      items.push({ line: continuation, before, after });
    }
  }

  if (items.some((item) => item.before !== item.after)) {
    const updatedLines = [...lines];
    for (const item of items) updatedLines[item.line - 1] = item.after;
    const updatedSource = updatedLines.join("\n");
    const updated = markdownBlocks(
      updatedSource,
      true,
      new BoundedTableTokenizer(),
    );
    const updatedList = updated.tokens[listIndex];
    if (
      !isOrderedList(updatedList) ||
      updatedList.start !== start ||
      updatedList.loose !== list.loose ||
      updated.offsets[listIndex] !== listOffset ||
      updated.tokens.length !== tokens.length
    )
      throw Error("structure");

    const updatedRows = listItemRows(
      updatedList,
      updatedSource,
      listOffset,
      firstLine,
    );
    if (
      !updatedRows ||
      updatedRows.length !== rows.length ||
      rows.some(
        (row, index) =>
          row.line !== updatedRows[index].line ||
          row.rowCount !== updatedRows[index].rowCount,
      )
    )
      throw Error("structure");

    if (
      list.items.some(({ raw: _raw, ...content }, index) => {
        const { raw: _updatedRaw, ...updatedContent } =
          updatedList.items[index];
        return JSON.stringify(content) !== JSON.stringify(updatedContent);
      }) ||
      tokens.some(
        (token, index) =>
          index !== listIndex &&
          JSON.stringify(token) !== JSON.stringify(updated.tokens[index]),
      )
    )
      throw Error("structure");
  }
  return { start, items };
}
