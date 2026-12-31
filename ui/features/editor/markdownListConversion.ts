import { ensureListHtmlStructure } from "./markdownListHtml.ts";
import type { ListFormat } from "./markdownListFormat.ts";
import type { Token, Tokens } from "marked";
import { markdownBlocks } from "../preview/markdownBlocks.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";
import {
  listItemRows,
  reindentContinuation,
  replaceListMarker,
} from "./markdownListPlan.ts";

const listMarker = /^( {0,3})([-+*]|\d{1,9}[.)])(?=[ \t]|$)/;

function hasContent(line: string) {
  return /[^ \t]/.test(line);
}

function isList(token: Token | undefined): token is Tokens.List {
  return token?.type === "list";
}

function listOverlaps(raw: string, offset: number, start: number, end: number) {
  if (offset >= end || offset + raw.length <= start) return false;
  let length = raw.length;
  while (length > 0 && " \t\n".includes(raw[length - 1])) length--;
  return offset + length > start;
}

function withoutNewCheckbox(tokens: Token[]) {
  const [first, ...rest] = tokens;
  if (first?.type === "checkbox") return rest;
  // 空行を挟むリストでは Marked がチェック欄を最初の段落内に置く。
  if (first?.type !== "paragraph" || first.tokens?.[0]?.type !== "checkbox")
    return tokens;
  const [checkbox, ...inline] = first.tokens;
  return [
    {
      ...first,
      raw: first.raw.slice(checkbox.raw.length),
      text: first.text.slice(checkbox.raw.length),
      tokens: inline,
    },
    ...rest,
  ];
}

export function convertMarkdownList(
  source: string,
  startLine: number,
  endLine: number,
  style: ListFormat,
): string | undefined {
  const lines = source.split("\n");
  const selected = lines.slice(startLine - 1, endLine);
  const start =
    lines.slice(0, startLine - 1).join("\n").length + Number(startLine > 1);
  const original = selected.join("\n");
  const end = start + original.length;
  const { tokens, offsets } = markdownBlocks(
    source,
    true,
    new BoundedTableTokenizer(),
  );
  const index = tokens.findIndex(
    (token, i) =>
      token.type === "list" && listOverlaps(token.raw, offsets[i], start, end),
  );
  const list = tokens[index];
  if (!isList(list)) return;

  const offset = offsets[index];
  const firstLine = source.slice(0, offset).split("\n").length;
  const rows = listItemRows(list, source, offset, firstLine);
  if (!rows || rows.length === 0) throw Error("structure");
  const lastItem = rows[rows.length - 1];
  const lastLine = lastItem.line + lastItem.rowCount - 1;
  if (
    firstLine < startLine ||
    lastLine > endLine ||
    selected.slice(0, firstLine - startLine).some(hasContent) ||
    selected.slice(lastLine - startLine + 1).some(hasContent)
  )
    throw Error("structure");
  const ordered = style === "ordered";
  if (
    list.ordered === ordered &&
    (style !== "task" || list.items.every((item) => item.task))
  )
    return original;

  for (const [itemIndex, { line, rowCount }] of rows.entries()) {
    const before = lines[line - 1];
    const marker = listMarker.exec(before);
    if (!marker) throw Error("structure");
    const bullet = list.ordered ? "-" : marker[2];
    const replacement = ordered ? `${itemIndex + 1}.` : bullet;
    const checkbox = style === "task" && !list.items[itemIndex].task;
    const { after, previousIndent, updatedIndent } = replaceListMarker(
      before,
      marker[0],
      marker[1] + replacement,
      checkbox ? "[ ] " : "",
    );
    selected[line - startLine] = after;
    if (previousIndent === updatedIndent) continue;
    for (
      let continuation = line + 1;
      continuation < line + rowCount;
      continuation++
    ) {
      selected[continuation - startLine] = reindentContinuation(
        lines[continuation - 1],
        previousIndent,
        updatedIndent,
      );
    }
  }
  const replacement = selected.join("\n");
  const updatedSource =
    source.slice(0, start) + replacement + source.slice(end);
  const updated = markdownBlocks(
    updatedSource,
    true,
    new BoundedTableTokenizer(),
  );
  const updatedList = updated.tokens[index];
  if (
    !isList(updatedList) ||
    updated.offsets[index] !== offset ||
    updatedList.ordered !== ordered ||
    (ordered && updatedList.start !== 1) ||
    updatedList.loose !== list.loose ||
    updated.tokens.length !== tokens.length ||
    JSON.stringify(
      listItemRows(updatedList, updatedSource, offset, firstLine),
    ) !== JSON.stringify(rows) ||
    JSON.stringify(updated.tokens.links) !== JSON.stringify(tokens.links) ||
    tokens.some(
      (token, tokenIndex) =>
        tokenIndex !== index &&
        JSON.stringify(token) !== JSON.stringify(updated.tokens[tokenIndex]),
    )
  )
    throw Error("structure");

  for (const [itemIndex, item] of list.items.entries()) {
    const after = updatedList.items[itemIndex];
    const addedCheckbox = style === "task" && !item.task;
    const afterTokens = addedCheckbox
      ? withoutNewCheckbox(after.tokens)
      : after.tokens;
    if (
      after.task !== (addedCheckbox || item.task) ||
      after.checked !== (addedCheckbox ? false : item.checked) ||
      after.loose !== item.loose ||
      after.text !== item.text ||
      JSON.stringify(afterTokens) !== JSON.stringify(item.tokens)
    )
      throw Error("structure");
  }
  ensureListHtmlStructure(source, tokens, list, updated.tokens, updatedList);
  return replacement;
}
