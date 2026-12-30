export type DelimitedFormat = "csv" | "tsv";
export type DelimitedCell = {
  start: number;
  end: number;
  value: string;
  quoted: boolean;
};
export type DelimitedTableData = {
  kind: "table";
  format: DelimitedFormat;
  source: string;
  rows: DelimitedCell[][];
  terminalNewline: boolean;
};
export type DelimitedTableProblem = "invalid" | "limit" | "lineEndings";

export const delimitedTableLimits = {
  bytes: 512 * 1024,
  rows: 5_000,
  columns: 100,
  cells: 50_000,
};
const encoder = new TextEncoder();

function quotedCell(source: string, start: number): DelimitedCell | undefined {
  const segments: string[] = [];
  let from = start + 1;
  for (
    let quote = source.indexOf('"', from);
    quote >= 0;
    quote = source.indexOf('"', from)
  ) {
    segments.push(source.slice(from, quote));
    if (source[quote + 1] !== '"')
      return { start, end: quote + 1, value: segments.join('"'), quoted: true };
    from = quote + 2;
  }
  return undefined;
}

function plainCell(
  source: string,
  start: number,
  delimiter: string,
): DelimitedCell {
  let end = start;
  while (
    end < source.length &&
    source[end] !== delimiter &&
    source[end] !== "\r" &&
    source[end] !== "\n"
  )
    end++;
  return { start, end, value: source.slice(start, end), quoted: false };
}

export function parseDelimitedTable(
  source: string,
  format: DelimitedFormat,
): DelimitedTableData | { kind: DelimitedTableProblem } {
  if (
    source.length > delimitedTableLimits.bytes ||
    encoder.encode(source).length > delimitedTableLimits.bytes
  )
    return { kind: "limit" };
  if (
    /\r(?!\n)/u.test(source) ||
    (source.includes("\r\n") && /(?<!\r)\n/u.test(source))
  )
    return { kind: "lineEndings" };
  const delimiter = format === "csv" ? "," : "\t";
  const rows: DelimitedCell[][] = [];
  let offset = 0;
  let cells = 0;
  do {
    const row: DelimitedCell[] = [];
    if (rows.length >= delimitedTableLimits.rows) return { kind: "limit" };
    while (true) {
      if (
        row.length >= delimitedTableLimits.columns ||
        cells >= delimitedTableLimits.cells
      )
        return { kind: "limit" };
      const cell =
        format === "csv" && source[offset] === '"'
          ? quotedCell(source, offset)
          : plainCell(source, offset, delimiter);
      if (
        !cell ||
        (format === "csv" && !cell.quoted && cell.value.includes('"'))
      )
        return { kind: "invalid" };
      row.push(cell);
      cells++;
      offset = cell.end;
      if (source[offset] === delimiter) {
        offset++;
        continue;
      }
      if (offset === source.length) break;
      if (source[offset] === "\r") offset += 2;
      else if (source[offset] === "\n") offset++;
      else return { kind: "invalid" };
      break;
    }
    if (rows[0] && row.length !== rows[0].length) return { kind: "invalid" };
    rows.push(row);
  } while (offset < source.length);
  return {
    kind: "table",
    format,
    source,
    rows,
    terminalNewline: source.endsWith("\n"),
  };
}

export type DelimitedEditProblem =
  | DelimitedTableProblem
  | "shape"
  | "tsvSeparator"
  | "tsvBom"
  | "invalidInput";

export function replaceDelimitedCell(
  table: DelimitedTableData,
  row: number,
  column: number,
  input: string,
  eol: string,
):
  | {
      kind: "edit";
      start: number;
      end: number;
      text: string;
      table: DelimitedTableData;
    }
  | { kind: "unchanged" | DelimitedEditProblem } {
  if (input.length > delimitedTableLimits.bytes) return { kind: "limit" };
  const cell = table.rows[row]?.[column];
  if (!cell) return { kind: "shape" };
  if (table.format === "tsv" && /[\t\r\n]/u.test(input))
    return { kind: "tsvSeparator" };
  // Reject code points that the text reader cannot reopen or encode losslessly.
  if (/[\p{Surrogate}\0]/u.test(input)) return { kind: "invalidInput" };
  const value = input.replace(/\r\n?|\n/gu, eol);
  if (value === cell.value) return { kind: "unchanged" };
  const atBomPosition = cell.start === 0 && value.startsWith("\uFEFF");
  if (table.format === "tsv" && atBomPosition) return { kind: "tsvBom" };
  // Readers can interpret a blank record as zero fields. TSV cannot quote an empty field.
  const emptySingleFieldRecord = !value && table.rows[row]?.length === 1;
  if (table.format === "tsv" && emptySingleFieldRecord)
    return { kind: "shape" };
  const quote =
    table.format === "csv" &&
    (cell.quoted ||
      /[,"\r\n]/u.test(value) ||
      atBomPosition ||
      emptySingleFieldRecord);
  const text = quote ? `"${value.replaceAll('"', '""')}"` : value;
  const updated = parseDelimitedTable(
    table.source.slice(0, cell.start) + text + table.source.slice(cell.end),
    table.format,
  );
  if (updated.kind !== "table") return updated;
  if (
    updated.rows.length !== table.rows.length ||
    updated.rows[0]?.length !== table.rows[0]?.length ||
    updated.terminalNewline !== table.terminalNewline
  )
    return { kind: "shape" };
  return {
    kind: "edit",
    start: cell.start,
    end: cell.end,
    text,
    table: updated,
  };
}
