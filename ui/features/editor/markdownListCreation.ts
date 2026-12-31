import type { ListFormat } from "./markdownListFormat.ts";
import { Parser, type Tokens } from "marked";
import { ensureListHtmlStructure } from "./markdownListHtml.ts";
import { markdownBlocks } from "../preview/markdownBlocks.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";

function matchesWholeBlock(raw: string, selected: string) {
  return raw === selected || raw === `${selected}\n`;
}

function listItemHtml(item: Tokens.ListItem, task: boolean) {
  if (item.task !== task || (task && item.checked !== false))
    throw Error("structure");
  const [body, extra] = task ? item.tokens.slice(1) : item.tokens;
  if (body?.type !== "text" || !body.tokens || extra) throw Error("structure");
  return Parser.parseInline(body.tokens);
}

export function createMarkdownList(
  source: string,
  startLine: number,
  endLine: number,
  style: ListFormat,
): string {
  const lines = source.split("\n");
  const selectedLines = lines.slice(startLine - 1, endLine);
  const selected = selectedLines.join("\n");
  const start =
    lines.slice(0, startLine - 1).join("\n").length + Number(startLine > 1);
  const before = markdownBlocks(source, true, new BoundedTableTokenizer());
  const blockIndex = before.offsets.indexOf(start);
  const paragraph = before.tokens[blockIndex];
  if (
    paragraph?.type !== "paragraph" ||
    !paragraph.tokens ||
    !matchesWholeBlock(paragraph.raw, selected)
  )
    throw Error("structure");

  const replacement = selectedLines
    .map((line, index) => {
      if (style === "ordered") return `${index + 1}. ${line}`;
      if (style === "task") return `- [ ] ${line}`;
      return `- ${line}`;
    })
    .join("\n");
  const updatedSource =
    source.slice(0, start) +
    replacement +
    source.slice(start + selected.length);
  const after = markdownBlocks(
    updatedSource,
    true,
    new BoundedTableTokenizer(),
  );
  const list = after.tokens[blockIndex];
  const ordered = style === "ordered";
  if (
    after.offsets[blockIndex] !== start ||
    list?.type !== "list" ||
    !matchesWholeBlock(list.raw, replacement) ||
    list.ordered !== ordered ||
    (ordered && list.start !== 1) ||
    list.loose ||
    list.items.length !== selectedLines.length ||
    after.tokens.length !== before.tokens.length ||
    JSON.stringify(after.tokens.links) !==
      JSON.stringify(before.tokens.links) ||
    before.tokens.some(
      (token, index) =>
        index !== blockIndex &&
        JSON.stringify(token) !== JSON.stringify(after.tokens[index]),
    )
  )
    throw Error("structure");

  const itemHtml = list.items.map((item: Tokens.ListItem) =>
    listItemHtml(item, style === "task"),
  );
  if (itemHtml.join("\n") !== Parser.parseInline(paragraph.tokens))
    throw Error("structure");
  ensureListHtmlStructure(source, before.tokens, paragraph, after.tokens, list);
  return replacement;
}
