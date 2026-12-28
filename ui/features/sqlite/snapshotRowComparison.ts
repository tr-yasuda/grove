import type { Database, SqlJsStatic, SqlValue } from "sql.js";
import type { SnapshotSide } from "../../../src/modules/preview/sqliteSnapshot.ts";
import {
  displayNames,
  displaySnapshotText,
  foldSqliteIdentifier,
  identifier,
  primaryKeyColumnNames,
  readPrimaryKeyIndex,
  readSnapshotColumns,
  readSnapshotTableInfo,
  readTables,
  snapshotTableId,
  textDecoderOptions,
  type SnapshotCell,
} from "./snapshotData.ts";

const MAX_COMPARE_ROWS = 2_000;
const MAX_COMPARE_COLUMNS = 24;
const MAX_COMPARE_VALUE_BYTES = 8 * 1024 * 1024;
const MAX_DISPLAYED_CHANGES = 100;

type Cell =
  | { type: "null"; value: null }
  | { type: "integer"; value: string }
  | { type: "real"; value: number }
  | { type: "text" | "blob"; value: Uint8Array };

export type ComparedCell = {
  type: Cell["type"];
  value: SnapshotCell;
  keyPreview?: string;
};

type ChangeKind = "added" | "changed" | "removed";
type ChangedRow = {
  kind: ChangeKind;
  before: (ComparedCell | null)[] | null;
  after: (ComparedCell | null)[] | null;
  changedColumns: number[];
};

export type RowDifferences = {
  kind: "compared";
  columns: string[];
  keyColumns: number[];
  counts: Record<ChangeKind, number>;
  changes: ChangedRow[];
};

export type RowComparisonReply =
  | RowDifferences
  | {
      kind: "unavailableTable" | "missingKey" | "nullKey" | "duplicateKey";
      side: SnapshotSide;
    }
  | {
      kind:
        | "rowLimit"
        | "valueLimit"
        | "unsupportedColumns"
        | "unsupportedCollation";
      side: SnapshotSide;
    }
  | { kind: "keyMismatch" | "columnLimit" | "incompatibleEncoding" | "failed" };

export type RowComparisonRequest = {
  kind: "compareRows";
  before: ArrayBuffer;
  after: ArrayBuffer;
  tableId: string;
};

type KeyColumn = { column: string; collation: string; descending: boolean };

function readTableForComparison(
  database: Database,
  name: string,
  side: SnapshotSide,
) {
  const table = readSnapshotTableInfo(database, name);
  if (
    table?.type !== "table" ||
    foldSqliteIdentifier(table.name) !== foldSqliteIdentifier(name) ||
    foldSqliteIdentifier(table.name).startsWith("sqlite_")
  )
    return { kind: "unavailableTable", side } as const;

  const columns = readSnapshotColumns(database, table.name);
  if (columns.length > MAX_COMPARE_COLUMNS)
    return { kind: "columnLimit" } as const;
  const keyIndex = readPrimaryKeyIndex(database, table.name);
  const keyNames = primaryKeyColumnNames(columns);
  if (keyNames.length === 0) return { kind: "missingKey", side } as const;
  if (columns.some(({ visibleInRows }) => !visibleInRows))
    return { kind: "unsupportedColumns", side } as const;

  const key: KeyColumn[] =
    keyIndex ??
    keyNames.map((column) => ({
      column,
      collation: "BINARY",
      descending: false,
    }));
  // SQLite は未登録の照合順序も、スキーマを読んだ後の collation_list に載せる。
  const builtinCollations = ["binary", "nocase", "rtrim"];
  if (
    key.some(
      ({ collation }) =>
        !builtinCollations.includes(foldSqliteIdentifier(collation)),
    )
  )
    return { kind: "unsupportedCollation", side } as const;

  const keyPositions = key.map(({ column }) =>
    columns.findIndex(({ name }) => name === column),
  );
  if (
    keyPositions.length === 0 ||
    keyPositions.some((position) => position < 0)
  )
    throw Error("Invalid primary key columns");

  const encoding = database.exec("PRAGMA main.encoding")[0]?.values[0]?.[0];
  if (
    encoding !== "UTF-8" &&
    encoding !== "UTF-16le" &&
    encoding !== "UTF-16be"
  )
    throw Error("Invalid SQLite text encoding");

  const from = `FROM main.${identifier(table.name)} AS compared_row`;
  const field = ({ column }: KeyColumn) => `compared_row.${identifier(column)}`;
  const nullKey = database.exec(
    `SELECT 1 ${from} WHERE ${key.map((part) => field(part) + " IS NULL").join(" OR ")} LIMIT 1`,
  );
  if (nullKey.length > 0) return { kind: "nullKey", side } as const;

  return {
    kind: "table",
    database,
    columns,
    key,
    keyPositions,
    encoding,
    from,
    order: key
      .map(
        (part) =>
          `${field(part)} COLLATE ${identifier(part.collation)}${part.descending ? " DESC" : ""}`,
      )
      .join(", "),
  } as const;
}

type ComparisonTable = Extract<
  ReturnType<typeof readTableForComparison>,
  { kind: "table" }
>;

function compatibleKeys(before: ComparisonTable, after: ComparisonTable) {
  return (
    before.key.length === after.key.length &&
    before.key.every((part, index) => {
      const other = after.key[index];
      return (
        foldSqliteIdentifier(part.column) ===
          foldSqliteIdentifier(other.column) &&
        foldSqliteIdentifier(part.collation) ===
          foldSqliteIdentifier(other.collation) &&
        part.descending === other.descending &&
        foldSqliteIdentifier(
          before.columns[before.keyPositions[index]].declaredType.trim(),
        ) ===
          foldSqliteIdentifier(
            after.columns[after.keyPositions[index]].declaredType.trim(),
          )
      );
    })
  );
}

function readCell(type: SqlValue, value: SqlValue): Cell {
  if (type === "null" && value === null) return { type, value };
  if (type === "integer" && typeof value === "string") return { type, value };
  if (type === "real" && typeof value === "number") return { type, value };
  if ((type === "text" || type === "blob") && value instanceof Uint8Array)
    return { type, value };
  throw Error("Invalid SQLite cell");
}

function readRows(
  table: ComparisonTable,
  side: SnapshotSide,
  normalizeText: boolean,
) {
  // sql.js の数値変換で64ビット整数を丸めず、文字列は不正な符号化もバイト単位で扱う。
  const selection = table.columns.map(({ name }) => {
    const column = `compared_row.${identifier(name)}`;
    return `typeof(${column}), CASE typeof(${column})
      WHEN 'text' THEN CAST(${column} AS BLOB)
      WHEN 'integer' THEN CAST(${column} AS TEXT)
      ELSE ${column} END`;
  });
  const rows: Cell[][] = [];
  let sourceBytes = 0;
  const decoder = new TextDecoder(table.encoding, textDecoderOptions);
  const encoder = new TextEncoder();
  const statement = table.database.prepare(
    `SELECT ${selection.join(", ")} ${table.from} ORDER BY ${table.order} LIMIT ?`,
    [MAX_COMPARE_ROWS + 1],
  );
  try {
    while (statement.step()) {
      if (rows.length === MAX_COMPARE_ROWS)
        return { kind: "rowLimit", side } as const;
      const values = statement.get();
      const row = table.columns.map((_, index) =>
        readCell(values[index * 2], values[index * 2 + 1]),
      );
      for (const cell of row) {
        if (!(cell.value instanceof Uint8Array)) continue;
        sourceBytes += cell.value.byteLength;
        if (sourceBytes > MAX_COMPARE_VALUE_BYTES)
          return { kind: "valueLimit", side } as const;
        if (cell.type === "text" && normalizeText) {
          try {
            cell.value = encoder.encode(decoder.decode(cell.value));
          } catch (error) {
            if (error instanceof TypeError)
              return { kind: "incompatibleEncoding" } as const;
            throw error;
          }
        }
      }
      rows.push(row);
    }
  } finally {
    statement.free();
  }
  return { kind: "rows", rows } as const;
}

function sameValue(before: Cell | undefined, after: Cell | undefined) {
  if (before?.type !== after?.type) return false;
  const previous = before?.value;
  const next = after?.value;
  if (previous instanceof Uint8Array && next instanceof Uint8Array)
    return (
      previous.byteLength === next.byteLength &&
      previous.every((byte, index) => byte === next[index])
    );
  return previous === next;
}

function keyPreview(cell: Cell, decoder: TextDecoder) {
  if (cell.type === "blob") {
    const hex = (value: Uint8Array) =>
      Array.from(value, (byte) =>
        byte.toString(16).toUpperCase().padStart(2, "0"),
      ).join("");
    const value = cell.value;
    const preview =
      value.length <= 16
        ? hex(value)
        : `${hex(value.subarray(0, 8))}…${hex(value.subarray(-8))}`;
    return `X'${preview}'`;
  }
  if (cell.type !== "text") return undefined;
  try {
    const value = decoder.decode(cell.value);
    const preview =
      value.length <= 48
        ? value
        : value.slice(0, 24).replace(/[\uD800-\uDBFF]$/u, "") +
          "…" +
          value.slice(-23).replace(/^[\uDC00-\uDFFF]/u, "");
    return JSON.stringify(preview);
  } catch (error) {
    if (error instanceof TypeError) return undefined;
    throw error;
  }
}

function displayCell(
  cell: Cell | undefined,
  decoder: TextDecoder,
  isKey: boolean,
): ComparedCell | null {
  if (!cell) return null;
  const { type } = cell;
  const preview = isKey ? keyPreview(cell, decoder) : undefined;
  if (type === "text")
    return {
      type,
      value: displaySnapshotText(cell.value, decoder),
      keyPreview: preview,
    };
  if (type === "blob")
    return {
      type,
      value: { bytes: cell.value.byteLength },
      keyPreview: preview,
    };
  return { type, value: cell.value === null ? null : String(cell.value) };
}

function loadKeys(
  database: Database,
  name: "old_keys" | "new_keys",
  table: ComparisonTable,
  rows: Cell[][],
) {
  const columns = table.key.map(
    ({ collation }, index) => `key_${index} COLLATE ${identifier(collation)}`,
  );
  const names = columns.map((_, index) => `key_${index}`);
  // No column affinity: matching uses SQLite's stored key values and collations.
  database.run(
    `CREATE TABLE ${name} (position INTEGER PRIMARY KEY, ${columns.join(", ")}, UNIQUE (${names.join(", ")}))`,
  );
  const placeholders = columns.map(
    (_, index) =>
      `CASE ?${index * 2 + 2}
      WHEN 'integer' THEN CAST(?${index * 2 + 3} AS INTEGER)
      WHEN 'text' THEN CAST(?${index * 2 + 3} AS TEXT)
      ELSE ?${index * 2 + 3} END`,
  );
  const insert = database.prepare(
    `INSERT INTO ${name} VALUES (?, ${placeholders.join(", ")})`,
  );
  try {
    for (const [position, row] of rows.entries()) {
      insert.run([
        position,
        ...table.keyPositions.flatMap((index) => [
          row[index].type,
          row[index].value,
        ]),
      ]);
    }
    return true;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "SQLITE_CONSTRAINT_UNIQUE"
    )
      return false;
    throw error;
  } finally {
    insert.free();
  }
}

export function compareRows(
  sqlite: SqlJsStatic,
  before: Database,
  after: Database,
  tableName: string,
): RowComparisonReply {
  const oldTable = readTableForComparison(before, tableName, "before");
  if (oldTable.kind !== "table") return oldTable;
  const newTable = readTableForComparison(after, tableName, "after");
  if (newTable.kind !== "table") return newTable;
  if (!compatibleKeys(oldTable, newTable)) return { kind: "keyMismatch" };

  const oldColumns = oldTable.columns.map(({ name }) =>
    foldSqliteIdentifier(name),
  );
  const newColumns = newTable.columns.map(({ name }) =>
    foldSqliteIdentifier(name),
  );
  const columnNames = [...new Set([...oldColumns, ...newColumns])];
  if (columnNames.length > MAX_COMPARE_COLUMNS) return { kind: "columnLimit" };
  const positions = columnNames.map((name) => {
    const before = oldColumns.indexOf(name);
    return {
      before,
      after: newColumns.indexOf(name),
      isKey: oldTable.keyPositions.includes(before),
    };
  });

  const normalizeText = oldTable.encoding !== newTable.encoding;
  const encoding = normalizeText ? "UTF-8" : oldTable.encoding;
  const oldRows = readRows(oldTable, "before", normalizeText);
  if (oldRows.kind !== "rows") return oldRows;
  const newRows = readRows(newTable, "after", normalizeText);
  if (newRows.kind !== "rows") return newRows;

  const keys = new sqlite.Database();
  const matched = new Map<number, number>();
  try {
    keys.run(`PRAGMA encoding = '${encoding}'; BEGIN`);
    if (!loadKeys(keys, "old_keys", oldTable, oldRows.rows))
      return { kind: "duplicateKey", side: "before" };
    if (!loadKeys(keys, "new_keys", newTable, newRows.rows))
      return { kind: "duplicateKey", side: "after" };
    const conditions = oldTable.key.map(
      (_, index) => `old_keys.key_${index} = new_keys.key_${index}`,
    );
    const pairs =
      keys.exec(
        `SELECT old_keys.position, new_keys.position FROM old_keys JOIN new_keys ON ${conditions.join(" AND ")}`,
      )[0]?.values ?? [];
    for (const [oldPosition, newPosition] of pairs) {
      if (typeof oldPosition !== "number" || typeof newPosition !== "number")
        throw Error("Invalid primary key match");
      matched.set(oldPosition, newPosition);
    }
  } finally {
    keys.close();
  }

  const result: RowDifferences = {
    kind: "compared",
    columns: displayNames(
      positions.map(
        (position) =>
          oldTable.columns[position.before]?.name ??
          newTable.columns[position.after].name,
      ),
    ),
    keyColumns: oldTable.keyPositions,
    counts: { added: 0, changed: 0, removed: 0 },
    changes: [],
  };
  const decoder = new TextDecoder(encoding, textDecoderOptions);
  function recordChange(
    kind: ChangeKind,
    oldRow: Cell[] | undefined,
    newRow: Cell[] | undefined,
    changedColumns: number[],
  ) {
    result.counts[kind]++;
    if (result.changes.length >= MAX_DISPLAYED_CHANGES) return;
    result.changes.push({
      kind,
      before: oldRow
        ? positions.map((position) =>
            displayCell(oldRow[position.before], decoder, position.isKey),
          )
        : null,
      after: newRow
        ? positions.map((position) =>
            displayCell(newRow[position.after], decoder, position.isKey),
          )
        : null,
      changedColumns,
    });
  }
  for (const [index, oldRow] of oldRows.rows.entries()) {
    const afterIndex = matched.get(index);
    if (afterIndex === undefined) {
      recordChange("removed", oldRow, undefined, []);
    } else {
      const newRow = newRows.rows[afterIndex];
      const differences = positions.flatMap((position, column) =>
        sameValue(oldRow[position.before], newRow[position.after])
          ? []
          : [column],
      );
      if (differences.length > 0)
        recordChange("changed", oldRow, newRow, differences);
    }
  }
  const matchedNewRows = new Set(matched.values());
  for (const [index, newRow] of newRows.rows.entries()) {
    if (!matchedNewRows.has(index))
      recordChange("added", undefined, newRow, []);
  }
  return result;
}

export async function compareSnapshotRowBytes(
  sqlite: SqlJsStatic,
  { before, after, tableId }: RowComparisonRequest,
): Promise<RowComparisonReply> {
  let previous: Database | undefined;
  let current: Database | undefined;
  try {
    previous = new sqlite.Database(new Uint8Array(before));
    previous.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
    const { names } = readTables(previous);
    const ids = await Promise.all(names.map(snapshotTableId));
    const table = names[ids.indexOf(tableId)];
    if (table === undefined)
      return { kind: "unavailableTable", side: "before" };

    current = new sqlite.Database(new Uint8Array(after));
    current.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
    return compareRows(sqlite, previous, current, table);
  } finally {
    previous?.close();
    current?.close();
  }
}
