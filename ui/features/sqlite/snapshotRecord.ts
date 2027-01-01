import type { Database, SqlValue } from "sql.js";
import {
  identifier,
  MAX_TABLE_ROWS,
  readSnapshotColumns,
  readTables,
  snapshotRowSource,
  snapshotTextDecoder,
  textDecoderOptions,
} from "./snapshotData.ts";
import type { SnapshotFilter } from "./snapshotFilter.ts";

export const SNAPSHOT_RECORD_PAGE_SIZE = 16;
const MAX_RECORD_VALUE_BYTES = 4_096;

export type SnapshotRecordRequest = {
  bytes: ArrayBuffer;
  tableIndex: number;
  rowIndex: number;
  filter?: SnapshotFilter;
  offset: number;
};

export type SnapshotRecordField = {
  label: string;
  type: "null" | "integer" | "real" | "text" | "blob";
  value: string | null;
  byteLength: number | null;
  truncated: boolean;
  encoding: "text" | "hex" | null;
};

export type SnapshotRecordResult =
  | {
      kind: "found";
      offset: number;
      total: number;
      fields: SnapshotRecordField[];
    }
  | { kind: "unsupported" }
  | { kind: "failed" };

function fieldSelection(name: string) {
  const column = `snapshot_row.${identifier(name)}`;
  return `typeof(${column}),
    CASE typeof(${column}) WHEN 'text' THEN length(CAST(${column} AS BLOB))
                          WHEN 'blob' THEN length(${column}) END,
    CASE typeof(${column}) WHEN 'text' THEN substr(CAST(${column} AS BLOB), 1, ${MAX_RECORD_VALUE_BYTES})
                          WHEN 'blob' THEN substr(${column}, 1, ${MAX_RECORD_VALUE_BYTES})
                          WHEN 'integer' THEN CAST(${column} AS TEXT)
                          ELSE ${column} END`;
}

function readField(
  label: string,
  type: SqlValue,
  byteLength: SqlValue,
  value: SqlValue,
  decoder: TextDecoder,
): SnapshotRecordField {
  if (
    (type === "null" && value === null) ||
    (type === "integer" && typeof value === "string") ||
    (type === "real" && typeof value === "number")
  ) {
    return {
      label,
      type,
      value: typeof value === "number" ? String(value) : value,
      byteLength: null,
      truncated: false,
      encoding: null,
    };
  }
  if ((type !== "text" && type !== "blob") || typeof byteLength !== "number")
    throw Error("Invalid SQLite record field");

  const bytes =
    value instanceof Uint8Array
      ? value
      : byteLength === 0 && value === null
        ? new Uint8Array()
        : null;
  if (!bytes || bytes.length !== Math.min(byteLength, MAX_RECORD_VALUE_BYTES))
    throw Error("Invalid SQLite record byte length");

  const truncated = byteLength > MAX_RECORD_VALUE_BYTES;
  if (type === "text") {
    try {
      // A truncated prefix may end within a code point. Keep its pending bytes
      // separate from the decoder used for subsequent fields.
      const text = truncated
        ? new TextDecoder(decoder.encoding, textDecoderOptions).decode(bytes, {
            stream: true,
          })
        : decoder.decode(bytes);
      if (!text.includes("\0"))
        return {
          label,
          type,
          value: text,
          byteLength,
          truncated,
          encoding: "text",
        };
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
    }
  }

  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return { label, type, value: hex, byteLength, truncated, encoding: "hex" };
}

export function readSnapshotRecord(
  database: Database,
  {
    tableIndex,
    rowIndex,
    filter,
    offset,
  }: Omit<SnapshotRecordRequest, "bytes">,
): SnapshotRecordResult {
  if (
    !Number.isInteger(tableIndex) ||
    tableIndex < 0 ||
    !Number.isInteger(rowIndex) ||
    rowIndex < 0 ||
    rowIndex >= MAX_TABLE_ROWS ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset % SNAPSHOT_RECORD_PAGE_SIZE !== 0
  )
    return { kind: "failed" };

  const table = readTables(database).names[tableIndex];
  if (table === undefined) return { kind: "failed" };

  const columns = readSnapshotColumns(database, table);
  const source = snapshotRowSource(database, table, filter, columns);
  if (!source.hasStableOrder) return { kind: "unsupported" };

  const visible = columns.filter(({ visibleInRows }) => visibleInRows);
  const page = visible.slice(offset, offset + SNAPSHOT_RECORD_PAGE_SIZE);
  if (page.length === 0) return { kind: "failed" };

  const selection = page.map(({ name }) => fieldSelection(name)).join(", ");
  const [result] = database.exec(
    `SELECT ${selection} ${source.sql} LIMIT 1 OFFSET ?`,
    [...source.parameters, rowIndex],
  );
  const row = result?.values[0];
  if (!row) return { kind: "failed" };

  const decoder = snapshotTextDecoder(database);
  const fields = page.map(({ label }, index) =>
    readField(
      label,
      row[index * 3],
      row[index * 3 + 1],
      row[index * 3 + 2],
      decoder,
    ),
  );
  return { kind: "found", fields, offset, total: visible.length };
}
