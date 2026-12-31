import { decodeHTMLStrict } from "entities";
import type { Token, Tokens } from "marked";
import { markdownStartLine } from "./markdownStartLine.ts";
import { markdownBlocks } from "./markdownBlocks.ts";
import { markdownLinkTarget } from "./markdownLinkTarget.ts";
import { BoundedTableTokenizer } from "./markdownTableTokenizer.ts";

type LinkTarget = { path: string; fragment: string };
type UsageLink = LinkTarget & { line: number; column: number };
type Positions = readonly number[] | undefined;

function headingLink(path: string, token: Tokens.Link): LinkTarget | undefined {
  if (!token.raw.startsWith("[")) return;
  const href = decodeHTMLStrict(token.href);
  if (href.startsWith("#")) {
    try {
      const fragment = decodeURIComponent(href.slice(1));
      if (fragment && !/\p{Cc}/u.test(fragment)) return { path, fragment };
    } catch {
      return;
    }
    return;
  }
  const target = markdownLinkTarget(path, token.href);
  if (target?.fragment && /\.(?:md|markdown)$/i.test(target.path))
    return { path: target.path, fragment: target.fragment };
}

function isLink(token: Token): token is Tokens.Link {
  return token.type === "link";
}

function isTable(token: Token): token is Tokens.Table {
  return token.type === "table";
}

function bracketCount(source: string) {
  let count = 0;
  for (
    let at = source.indexOf("[");
    at !== -1;
    at = source.indexOf("[", at + 1)
  )
    count++;
  return count;
}

function withPositions<Item>(
  items: readonly Item[],
  raw: (item: Item) => string,
  positions: Positions,
  visit: (item: Item, positions: Positions, index: number) => void,
) {
  const counts = positions && items.map((item) => bracketCount(raw(item)));
  if (
    !positions ||
    counts?.reduce((total, count) => total + count, 0) !== positions.length
  ) {
    items.forEach((item, index) => visit(item, undefined, index));
    return;
  }
  let start = 0;
  for (const [index, item] of items.entries()) {
    const end = start + counts[index];
    visit(item, positions.slice(start, end), index);
    start = end;
  }
}

function tableCells(row: string) {
  const cells: string[] = [];
  let start = 0;
  let escaped = false;
  for (let index = 0; index < row.length; index++) {
    const character = row[index];
    if (character === "|" && !escaped) {
      cells.push(row.slice(start, index));
      start = index + 1;
    }
    escaped = character === "\\" && !escaped;
  }
  cells.push(row.slice(start));
  if (/^[ \t]*$/.test(cells[0])) cells.shift();
  return cells;
}

export function markdownUsageLinks(
  source: string,
  path: string,
): { links: UsageLink[]; omitted: number } {
  const document = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // メタデータと解釈できる範囲にも、プレビューが本文に適用する参照定義があり得る。
  const metadataEnd = markdownStartLine(document.split("\n"));
  let bracket = document.indexOf("[");
  if (bracket === -1) return { links: [], omitted: 0 };
  const { tokens, offsets } = markdownBlocks(
    document,
    true,
    new BoundedTableTokenizer(),
  );
  const links: UsageLink[] = [];
  let omitted = 0;
  let line = 1;
  let lineStart = 0;
  let lineEnd = document.indexOf("\n");
  function record(target: LinkTarget, position: number | undefined) {
    if (position === undefined) {
      omitted++;
      return;
    }
    while (lineEnd !== -1 && position > lineEnd) {
      line++;
      lineStart = lineEnd + 1;
      lineEnd = document.indexOf("\n", lineStart);
    }
    if (line <= metadataEnd) return;
    links.push({ line, column: position - lineStart + 1, ...target });
  }

  // Marked は引用符やリストの字下げ、表のエスケープを除く。開き角括弧の数と順序は変わらない。
  function inlineLinks(inline: readonly Token[], positions: Positions) {
    withPositions(
      inline,
      (token) => token.raw,
      positions,
      (token, offsets) => {
        if (isLink(token)) {
          const target = headingLink(path, token);
          if (target) record(target, offsets?.[0]);
        } else if (
          token.type === "strong" ||
          token.type === "em" ||
          token.type === "del"
        ) {
          inlineLinks(token.tokens ?? [], offsets);
        }
      },
    );
  }
  function visitTable(table: Tokens.Table, positions: Positions) {
    const [header, , ...body] = table.raw.split("\n");
    const parsedRows = [table.header, ...table.rows];
    const rawRows = [header, ...body.filter((row) => /[^ \t]/.test(row))];
    if (rawRows.length !== parsedRows.length) {
      for (const row of parsedRows)
        for (const cell of row) inlineLinks(cell.tokens, undefined);
      return;
    }
    withPositions(
      rawRows,
      (row) => row,
      positions,
      (row, rowPositions, rowIndex) => {
        const cells = parsedRows[rowIndex];
        const rawCells = tableCells(row);
        withPositions(
          rawCells,
          (cell) => cell,
          rowPositions,
          (_cell, cellPositions, cellIndex) => {
            if (cellIndex < cells.length)
              inlineLinks(cells[cellIndex].tokens, cellPositions);
          },
        );
        for (const cell of cells.slice(rawCells.length))
          inlineLinks(cell.tokens, undefined);
      },
    );
  }
  function visitBlocks(blocks: readonly Token[], positions: Positions) {
    withPositions(blocks, (block) => block.raw, positions, visitBlock);
  }
  function visitBlock(token: Token, positions: Positions) {
    if (isTable(token)) {
      visitTable(token, positions);
      return;
    }
    switch (token.type) {
      case "paragraph":
      case "text":
      case "heading":
        inlineLinks(token.tokens ?? [], positions);
        break;
      case "blockquote":
        visitBlocks(token.tokens ?? [], positions);
        break;
      case "list":
        withPositions<Tokens.ListItem>(
          token.items,
          (item) => item.raw,
          positions,
          (item, itemPositions) => {
            visitBlocks(item.tokens, itemPositions);
          },
        );
        break;
    }
  }

  for (const [index, token] of tokens.entries()) {
    const end = offsets[index + 1] ?? document.length;
    const positions: number[] = [];
    while (bracket !== -1 && bracket < end) {
      positions.push(bracket);
      bracket = document.indexOf("[", bracket + 1);
    }
    visitBlock(token, positions);
  }
  return { links, omitted };
}
