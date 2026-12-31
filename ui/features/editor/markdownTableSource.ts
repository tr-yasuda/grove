import { lexer, type Token, type Tokens } from "marked";

type MarkdownTableAlignment = null | "left" | "center" | "right";

export type MarkdownTable = {
  rows: string[][];
  align: MarkdownTableAlignment[];
};

type CellSource = { start: number; end: number; text: string };
type RowSource = {
  line: string;
  cells: CellSource[];
  hasPipe: boolean;
  leadingPipe: boolean;
  trailingPipe: boolean;
};

function pipeOffsets(text: string): number[] {
  const offsets: number[] = [];
  let escaped = false;
  for (let offset = 0; offset < text.length; offset++) {
    const character = text[offset];
    if (character === "|" && !escaped) offsets.push(offset);
    escaped = character === "\\" && !escaped;
  }
  return offsets;
}

function readCell(line: string, start: number, end: number): CellSource {
  while (start < end && (line[start] === " " || line[start] === "\t")) start++;
  while (end > start && (line[end - 1] === " " || line[end - 1] === "\t"))
    end--;
  return { start, end, text: line.slice(start, end) };
}

function readRow(line: string): RowSource {
  const separators = [-1, ...pipeOffsets(line), line.length];
  const cells = separators
    .slice(1)
    .map((end, index) => readCell(line, separators[index] + 1, end));
  const hasPipe = separators.length > 2;
  const leadingPipe = hasPipe && cells[0].text === "";
  const trailingPipe = hasPipe && cells.at(-1)?.text === "";
  if (leadingPipe) cells.shift();
  if (trailingPipe) cells.pop();
  return { line, cells, hasPipe, leadingPipe, trailingPipe };
}

function isTable(token: Token | undefined): token is Tokens.Table {
  return token?.type === "table";
}

function readTable(source: string) {
  const tokens = lexer(source, { gfm: true });
  const [token] = tokens;
  if (tokens.length !== 1 || !isTable(token) || token.raw !== source) return;
  const [header, delimiter, ...body] = source.split("\n").map(readRow);
  const rows = [header, ...body];
  const tokenRows = [token.header, ...token.rows];
  // Marked also consumes unmarked text after a table and pads or truncates its cells.
  if (
    body.some((row) => !row.hasPipe) ||
    rows.length !== tokenRows.length ||
    delimiter.cells.length !== token.align.length ||
    rows.some(
      (row, index) =>
        row.cells.length !== token.align.length ||
        row.cells.some(
          (cell, column) =>
            cell.text.replaceAll("\\|", "|") !== tokenRows[index][column]?.text,
        ),
    )
  )
    return;
  return { rows, align: token.align, delimiter };
}

export function parseMarkdownTable(source: string): MarkdownTable {
  const table = readTable(source);
  if (!table) throw Error("structure");
  const { rows, align } = table;
  return { rows: rows.map((row) => row.cells.map((cell) => cell.text)), align };
}

function alignmentMarker(
  align: MarkdownTableAlignment,
  dashes = "---",
): string {
  const left = align === "left" || align === "center" ? ":" : "";
  const right = align === "right" || align === "center" ? ":" : "";
  return left + dashes + right;
}

function formatRow(values: string[]): string {
  return `| ${values.join(" | ")} |`;
}

function writeRow(
  row: RowSource,
  values: string[],
  addBorders: boolean,
): string {
  const { line, cells } = row;
  if (cells.every((cell, index) => cell.text === values[index])) return line;

  let previousEnd = 0;
  const parts = cells.map((cell, index) => {
    const value = values[index];
    const padding =
      value !== cell.text && value.endsWith("\\") && line[cell.end] === "|"
        ? " "
        : "";
    const part = line.slice(previousEnd, cell.start) + value + padding;
    previousEnd = cell.end;
    return part;
  });
  const left = addBorders && !row.leadingPipe ? "|" : "";
  const text = left + parts.join("") + line.slice(previousEnd);
  if (addBorders && !row.trailingPipe)
    return text + (text.endsWith("\\") ? " |" : "|");
  return text;
}

function matchesTable(source: string, expected: MarkdownTable): boolean {
  const table = readTable(source);
  return (
    table !== undefined &&
    table.align.length === expected.align.length &&
    table.align.every((align, index) => align === expected.align[index]) &&
    table.rows.length === expected.rows.length &&
    table.rows.every((row, index) =>
      row.cells.every(
        (cell, column) => cell.text === expected.rows[index][column],
      ),
    )
  );
}

export function serializeMarkdownTable(
  table: MarkdownTable,
  original?: string,
): string {
  if (
    table.align.length === 0 ||
    table.rows.length === 0 ||
    table.rows.some((row) => row.length !== table.align.length)
  )
    throw Error("structure");
  for (const row of table.rows) {
    for (const value of row) {
      if (/[\r\n]/.test(value)) throw Error("newline");
      if (pipeOffsets(value).length > 0) throw Error("pipe");
    }
  }

  const previous = original === undefined ? undefined : readTable(original);
  if (original !== undefined && !previous) throw Error("structure");
  if (
    !previous ||
    table.rows.length !== previous.rows.length ||
    table.align.length !== previous.align.length
  ) {
    const [header, ...body] = table.rows.map(formatRow);
    const delimiter = formatRow(
      table.align.map((align) => alignmentMarker(align)),
    );
    const source = [header, delimiter, ...body].join("\n");
    if (matchesTable(source, table)) return source;
    throw Error("structure");
  }

  const delimiterValues = previous.delimiter.cells.map((cell, index) =>
    table.align[index] === previous.align[index]
      ? cell.text
      : alignmentMarker(table.align[index], cell.text.replaceAll(":", "")),
  );
  for (const addBorders of [false, true]) {
    const [header, ...body] = previous.rows.map((row, index) =>
      writeRow(row, table.rows[index], addBorders),
    );
    const delimiter = writeRow(previous.delimiter, delimiterValues, addBorders);
    const source = [header, delimiter, ...body].join("\n");
    if (matchesTable(source, table)) return source;
  }
  throw Error("structure");
}
