import type { Database, SqlValue } from "sql.js";
import {
  parseSnapshotFilterValue,
  type SnapshotFilter,
} from "./snapshotFilter.ts";
import { explainSelection, type PlanStep } from "./snapshotPlan.ts";

const MAX_TABLES = 128;
export const MAX_TABLE_ROWS = 100;
const MAX_TABLE_COLUMNS = 24;
export const MAX_TEXT_BYTES = 512;
const MAX_DEFINITION_CHARS = 8_000;
const MAX_NAME_LENGTH = 160;
const NAME_PREFIX_LENGTH = 96;
const NAME_SUFFIX_LENGTH = 55;
export const textDecoderOptions = { fatal: true, ignoreBOM: true };

export type SnapshotCatalog = { names: string[]; moreTables: boolean };
export type SnapshotCell =
  | string
  | null
  | { bytes: number }
  | { kind: "invalidText" };
export type SnapshotRows = {
  columns: string[];
  rows: SnapshotCell[][];
  moreRows: boolean;
  omittedColumns: boolean;
};
export type SnapshotTable = SnapshotRows & {
  definition: string;
  plan: PlanStep[] | null;
};

export function displayNames(names: string[]) {
  const labels = names.map((name) => {
    const label =
      name.length <= MAX_NAME_LENGTH && !name.trim()
        ? JSON.stringify(name)
        : name;
    if (label.length <= MAX_NAME_LENGTH) return label;
    return (
      label.slice(0, NAME_PREFIX_LENGTH).replace(/[\uD800-\uDBFF]$/u, "") +
      "…" +
      label.slice(-NAME_SUFFIX_LENGTH).replace(/^[\uDC00-\uDFFF]/u, "")
    );
  });
  // Native options and table cells collapse whitespace before rendering.
  const visibleLabel = (label: string) => label.replace(/\s+/gu, " ").trim();
  const reserved = new Set(labels.map(visibleLabel));
  const used = new Set<string>();
  return labels.map((label, index) => {
    let display = label;
    let key = visibleLabel(display);
    let position = index + 1;
    if (used.has(key)) {
      do {
        display = `#${position++} ${label}`;
        key = visibleLabel(display);
      } while (reserved.has(key) || used.has(key));
    }
    used.add(key);
    return display;
  });
}

export async function snapshotTableId(name: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(name),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function readTables(database: Database): SnapshotCatalog {
  const statement = database.prepare("PRAGMA main.table_list");
  const names: string[] = [];
  try {
    while (statement.step()) {
      const [, name, type] = statement.get();
      if (
        type !== "table" ||
        typeof name !== "string" ||
        name.toLowerCase().startsWith("sqlite_")
      ) {
        continue;
      }
      if (names.length === MAX_TABLES)
        return { names: names.sort(), moreTables: true };
      names.push(name);
    }
    return { names: names.sort(), moreTables: false };
  } finally {
    statement.free();
  }
}

export function identifier(name: string) {
  if (name.includes("\0")) throw Error("Invalid SQLite identifier");
  return '"' + name.replaceAll('"', '""') + '"';
}

export function foldSqliteIdentifier(name: string) {
  // SQLite resolves identifiers case-insensitively only within ASCII.
  return name.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
}

export function readSnapshotColumns(database: Database, table: string) {
  const metadata =
    database.exec(`PRAGMA main.table_xinfo(${identifier(table)})`)[0]?.values ??
    [];
  const columns = metadata.map(
    ([, name, declaredType, , , primaryKeyOrder, hidden]) => {
      if (
        typeof name !== "string" ||
        typeof declaredType !== "string" ||
        typeof primaryKeyOrder !== "number"
      ) {
        throw Error("Invalid SQLite column metadata");
      }
      return {
        name,
        declaredType,
        primaryKeyOrder,
        visibleInRows: hidden === 0 || hidden === 3,
      };
    },
  );
  const labels = displayNames(columns.map(({ name }) => name));
  return columns.map((column, index) => ({ ...column, label: labels[index] }));
}

export function selectCell(alias: RowSource["alias"], column: string) {
  const quoted = `${alias}.${identifier(column)}`;
  // Bound the value before sql.js copies it from WASM. Casting INTEGER in SQL
  // keeps all 64 bits even when the renderer cannot represent it as a number.
  return `typeof(${quoted}), CASE typeof(${quoted})
    WHEN 'blob' THEN length(${quoted})
    WHEN 'text' THEN substr(CAST(${quoted} AS BLOB), 1, ${MAX_TEXT_BYTES + 1})
    WHEN 'integer' THEN CAST(${quoted} AS TEXT)
    ELSE ${quoted}
  END`;
}

export function displaySnapshotText(
  value: Uint8Array,
  decoder: TextDecoder,
): SnapshotCell {
  try {
    if (value.byteLength <= MAX_TEXT_BYTES) return decoder.decode(value);
    // A prefix can end in the middle of a valid code point.
    const prefixDecoder = new TextDecoder(decoder.encoding, textDecoderOptions);
    return (
      prefixDecoder.decode(value.subarray(0, MAX_TEXT_BYTES), {
        stream: true,
      }) + "…"
    );
  } catch (error) {
    if (error instanceof TypeError) return { kind: "invalidText" };
    throw error;
  }
}

export function readCell(
  type: SqlValue,
  value: SqlValue,
  decoder: TextDecoder,
): SnapshotCell {
  if (type === "blob" && typeof value === "number") return { bytes: value };
  if (type === "text" && value === null) return "";
  if (type === "text" && value instanceof Uint8Array) {
    return displaySnapshotText(value, decoder);
  }
  if (type === "null" && value === null) return null;
  if (type === "integer" && typeof value === "string") return value;
  if (type === "real" && typeof value === "number") return String(value);
  throw Error("Invalid SQLite cell");
}

export function readPrimaryKeyIndex(database: Database, table: string) {
  const indexes =
    database.exec(`PRAGMA main.index_list(${identifier(table)})`)[0]?.values ??
    [];
  const primaryKey = indexes.find(([, , , origin]) => origin === "pk");
  if (!primaryKey) return undefined;
  const [, name] = primaryKey;
  if (typeof name !== "string") throw Error("Invalid SQLite primary key index");
  const columns =
    database.exec(`PRAGMA main.index_xinfo(${identifier(name)})`)[0]?.values ??
    [];
  return columns
    .filter(([, , , , , key]) => key === 1)
    .map(([, , column, descending, collation]) => {
      if (
        typeof column !== "string" ||
        typeof collation !== "string" ||
        (descending !== 0 && descending !== 1)
      )
        throw Error("Invalid SQLite primary key column");
      return { column, collation, descending: descending === 1 };
    });
}

type SnapshotColumns = ReturnType<typeof readSnapshotColumns>;

export function primaryKeyColumnNames(columns: SnapshotColumns) {
  return columns
    .filter(({ primaryKeyOrder }) => primaryKeyOrder > 0)
    .sort((left, right) => left.primaryKeyOrder - right.primaryKeyOrder)
    .map(({ name }) => name);
}

export function displayedColumns(
  columns: SnapshotColumns,
  priorityColumn?: SnapshotColumns[number],
) {
  // Virtual generated columns can execute schema expressions when selected.
  const visible = columns.filter(({ visibleInRows }) => visibleInRows);
  return (
    priorityColumn
      ? [
          priorityColumn,
          ...visible.filter((column) => column !== priorityColumn),
        ]
      : visible
  ).slice(0, MAX_TABLE_COLUMNS);
}

export function readSnapshotTableInfo(database: Database, table: string) {
  const [, name, type, , withoutRowid] =
    database.exec(`PRAGMA main.table_list(${identifier(table)})`)[0]
      ?.values[0] ?? [];
  return typeof name === "string" && typeof type === "string"
    ? { name, type, withoutRowid: withoutRowid === 1 }
    : undefined;
}

type RowSource = {
  alias: "snapshot_row" | "parent_row";
  sql: string;
  parameters: SqlValue[];
};

export function snapshotRowOrder(
  database: Database,
  table: string,
  tableColumns: SnapshotColumns,
) {
  let order: string | undefined;
  if (readSnapshotTableInfo(database, table)?.withoutRowid) {
    const primaryKey = readPrimaryKeyIndex(database, table);
    if (!primaryKey?.length) throw Error("Missing SQLite primary key index");
    // The declared column collations can tie values that are distinct in the PK.
    order = primaryKey
      .map(
        ({ column, collation, descending }) =>
          `snapshot_row.${identifier(column)} COLLATE ${identifier(collation)}${descending ? " DESC" : ""}`,
      )
      .join(", ");
  } else {
    const rowid = ["rowid", "_rowid_", "oid"].find(
      (alias) =>
        !tableColumns.some(({ name }) => foldSqliteIdentifier(name) === alias),
    );
    if (rowid) order = `snapshot_row.${identifier(rowid)}`;
  }
  return order;
}

export function snapshotRowSource(
  database: Database,
  table: string,
  filter?: SnapshotFilter,
  tableColumns = readSnapshotColumns(database, table),
): RowSource & { hasStableOrder: boolean } {
  const columns = displayedColumns(tableColumns);
  let condition = "";
  const parameters: SqlValue[] = [];
  if (filter !== undefined) {
    if (!filter || !Number.isInteger(filter.column))
      throw Error("Unsupported SQLite filter");
    const column = columns[filter.column];
    const parsed = parseSnapshotFilterValue(filter);
    if (!column || !parsed) throw Error("Unsupported SQLite filter");
    const reference = `snapshot_row.${identifier(column.name)}`;
    if (parsed.type === "null") {
      condition = `WHERE ${reference} IS NULL`;
    } else {
      const parameter = parsed.type === "integer" ? "CAST(? AS INTEGER)" : "?";
      // Unary + removes column affinity; BINARY overrides declared collation.
      condition = `WHERE typeof(${reference}) = ? AND +${reference} COLLATE BINARY = ${parameter}`;
      parameters.push(parsed.type, parsed.value);
    }
  }
  const order = snapshotRowOrder(database, table, tableColumns);
  // Without a visible rowid alias, an index scan could change which row an
  // offset denotes between the preview and the parent lookup.
  const from = `FROM main.${identifier(table)} AS snapshot_row`;
  const where = condition ? ` ${condition}` : "";
  return {
    alias: "snapshot_row",
    hasStableOrder: order !== undefined,
    sql: order
      ? `${from}${where} ORDER BY ${order}`
      : `${from} NOT INDEXED${where}`,
    parameters,
  };
}

export function readTable(
  database: Database,
  table: string,
  filter?: SnapshotFilter,
): SnapshotTable {
  const columns = readSnapshotColumns(database, table);
  const source = snapshotRowSource(database, table, filter, columns);
  return readTableSelection(database, table, source, MAX_TABLE_ROWS, columns);
}

export function readTableSelection(
  database: Database,
  table: string,
  source: RowSource,
  limit: number,
  tableColumns = readSnapshotColumns(database, table),
): SnapshotTable {
  const definition = database.exec(
    "SELECT substr(sql, 1, ?) FROM main.sqlite_schema WHERE type = 'table' AND name = ?",
    [MAX_DEFINITION_CHARS + 1, table],
  )[0]?.values[0]?.[0];
  if (typeof definition !== "string")
    throw Error("Missing SQLite table definition");

  const columns = displayedColumns(tableColumns);
  if (columns.length === 0) throw Error("Missing SQLite table columns");

  const sql = `SELECT ${columns.map(({ name }) => selectCell(source.alias, name)).join(", ")} ${source.sql} LIMIT ?`;
  const parameters = [...source.parameters, limit + 1];
  return {
    ...readSnapshotRows(database, sql, parameters, columns, limit),
    plan: explainSelection(database, sql, parameters),
    definition:
      definition.length <= MAX_DEFINITION_CHARS
        ? definition
        : definition.slice(0, MAX_DEFINITION_CHARS) + "…",
    omittedColumns: tableColumns.length !== columns.length,
  };
}

export function snapshotTextDecoder(database: Database) {
  const encoding = database.exec("PRAGMA main.encoding")[0]?.values[0]?.[0];
  if (typeof encoding !== "string") throw Error("Missing SQLite encoding");
  return new TextDecoder(encoding, textDecoderOptions);
}

export function readSnapshotRows(
  database: Database,
  sql: string,
  parameters: SqlValue[],
  columns: SnapshotColumns,
  limit: number,
) {
  const decoder = snapshotTextDecoder(database);
  const statement = database.prepare(sql, parameters);
  const rows: SnapshotCell[][] = [];
  let moreRows = false;
  try {
    while (statement.step()) {
      if (rows.length === limit) {
        moreRows = true;
        break;
      }
      const values = statement.get();
      rows.push(
        columns.map((_, index) =>
          readCell(values[index * 2], values[index * 2 + 1], decoder),
        ),
      );
    }
  } finally {
    statement.free();
  }
  return { columns: columns.map(({ label }) => label), rows, moreRows };
}
