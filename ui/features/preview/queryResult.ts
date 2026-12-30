export type QueryCell =
  | number
  | bigint
  | string
  | null
  | { kind: "blob" }
  | { kind: "truncated"; text: string };

export type QueryTable = { columns: string[]; rows: QueryCell[][] };

export type QueryResponse = { tables: QueryTable[] } | { error: string };

export function queryCellText(cell: QueryCell): string {
  if (cell === null) return "NULL";
  if (typeof cell !== "object") return String(cell);
  return cell.kind === "blob" ? "[BLOB]" : cell.text;
}
