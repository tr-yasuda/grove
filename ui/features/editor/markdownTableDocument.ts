import {
  markdownBlocks,
  markdownMetadataEnd,
} from "../preview/markdownBlocks.ts";
import {
  parseMarkdownTable,
  serializeMarkdownTable,
  type MarkdownTable,
} from "./markdownTableSource.ts";

function blocks(source: string) {
  const { tokens, offsets } = markdownBlocks(source);
  return tokens.flatMap((token, index) => {
    if (token.type === "space") return [];
    const from = offsets[index];
    let end = token.raw.length;
    while (end > 0 && token.raw[end - 1] === "\n") end--;
    const raw = token.raw.slice(0, end);
    return [{ type: token.type, from, raw }];
  });
}

type DocumentTable = {
  text: string;
  from: number;
  to: number;
  eol: string;
  original?: string;
  table?: MarkdownTable;
};

function replacement(target: DocumentTable, source: string) {
  const { text, from, to, eol, original } = target;
  const before = text.slice(0, from);
  const after = text.slice(to);
  const prefix =
    original === undefined && before && !before.endsWith(eol + eol) ? eol : "";
  const suffix =
    original === undefined &&
    (after ? !after.startsWith(eol + eol) : text.endsWith(eol))
      ? eol
      : "";
  const insert = prefix + source.replaceAll("\n", eol) + suffix;
  const next = before + insert + after;
  const start = (before + prefix).replaceAll("\r\n", "\n").length;
  const updated = blocks(next.replaceAll("\r\n", "\n"));
  const tableIndex = updated.findIndex(
    (b) => b.from === start && b.type === "table" && b.raw === source,
  );
  if (tableIndex < 0) throw Error("position");
  const rest = updated.toSpliced(tableIndex, 1);
  const previous = blocks(text.replaceAll("\r\n", "\n")).filter(
    (b) => original === undefined || b.from !== start,
  );
  if (
    previous.length !== rest.length ||
    previous.some(
      (b, index) => b.type !== rest[index].type || b.raw !== rest[index].raw,
    )
  )
    throw Error("position");
  return { from, to, insert, text: next };
}

export function openMarkdownTable(text: string, line: number): DocumentTable {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  if (
    line <= markdownMetadataEnd(lines) ||
    line > lines.length ||
    lines.some((s) => /[\r\n]/.test(s))
  )
    throw Error("position");
  const before = lines.slice(0, line - 1);
  const offset = before.join("\n").length + (line > 1 ? 1 : 0);
  const source = lines.join("\n");
  const selected = blocks(source).find(
    (b) =>
      b.type === "table" && b.from <= offset && offset < b.from + b.raw.length,
  );
  if (selected) {
    const original = selected.raw;
    if (!source.startsWith(original, selected.from)) throw Error("structure");
    const from = source.slice(0, selected.from).replaceAll("\n", eol).length;
    const to = from + original.replaceAll("\n", eol).length;
    return {
      text,
      from,
      to,
      eol,
      original,
      table: parseMarkdownTable(original),
    };
  }
  if (lines[line - 1].trim()) throw Error("position");
  const from = offset + (line - 1) * (eol.length - 1);
  const target = { text, from, to: from + lines[line - 1].length, eol };
  replacement(target, "| A | B |\n| --- | --- |\n|   |   |");
  return target;
}

export function editMarkdownTable(target: DocumentTable, table: MarkdownTable) {
  return replacement(target, serializeMarkdownTable(table, target.original));
}
