import type { Database } from "sql.js";
import {
  foldSqliteIdentifier,
  identifier,
  MAX_TABLE_ROWS,
  primaryKeyColumnNames,
  readPrimaryKeyIndex,
  readSnapshotColumns,
  readSnapshotTableInfo,
  readTableSelection,
  readTables,
  snapshotRowSource,
  type SnapshotTable,
} from "./snapshotData.ts";
import type { SnapshotFilter } from "./snapshotFilter.ts";
import {
  readForeignKeyDeclarations,
  referencedColumnNames,
} from "./snapshotRelations.ts";

type ParentRowQuery = {
  tableIndex: number;
  rowIndex: number;
  keyIndex: number;
  filter?: SnapshotFilter;
};

export type ParentRowRequest = ParentRowQuery & {
  kind: "findParentRow";
  bytes: ArrayBuffer;
};

type ParentRowFailure =
  | "nullKey"
  | "orphaned"
  | "ambiguous"
  | "missingTable"
  | "invalidKey"
  | "unsupportedKey"
  | "failed";

export type ParentRowReply =
  | { kind: "found"; table: SnapshotTable }
  | { kind: ParentRowFailure };

export function readParentRow(
  database: Database,
  { tableIndex, rowIndex, keyIndex, filter }: ParentRowQuery,
): ParentRowReply {
  const child = readTables(database).names[tableIndex];
  if (
    typeof child !== "string" ||
    !Number.isInteger(rowIndex) ||
    rowIndex < 0 ||
    rowIndex >= MAX_TABLE_ROWS
  )
    return { kind: "failed" };

  const key = readForeignKeyDeclarations(database, child).keys[keyIndex];
  if (!key) return { kind: "failed" };
  if (key.columnCount !== key.columns.length) return { kind: "unsupportedKey" };
  const parent = readSnapshotTableInfo(database, key.parentName);
  if (!parent) return { kind: "missingTable" };
  if (
    parent.type !== "table" ||
    foldSqliteIdentifier(parent.name).startsWith("sqlite_")
  )
    return { kind: "unsupportedKey" };

  const childColumns = readSnapshotColumns(database, child);
  const parentColumns = readSnapshotColumns(database, parent.name);
  const implicitKeyIndex =
    key.columns[0]?.to === null
      ? readPrimaryKeyIndex(database, parent.name)
      : undefined;
  const parentKeyNames = referencedColumnNames(
    key,
    implicitKeyIndex?.map(({ column }) => column) ??
      primaryKeyColumnNames(parentColumns),
  );
  const childValues: string[] = [];
  const nullChecks: string[] = [];
  const matches: string[] = [];
  for (const [position, { from }] of key.columns.entries()) {
    const to = parentKeyNames[position];
    if (to === null) return { kind: "invalidKey" };
    const childColumn = childColumns.find(
      ({ name }) => foldSqliteIdentifier(name) === foldSqliteIdentifier(from),
    );
    const parentColumn = parentColumns.find(
      ({ name }) => foldSqliteIdentifier(name) === foldSqliteIdentifier(to),
    );
    if (!childColumn || !parentColumn) return { kind: "invalidKey" };
    if (!childColumn.visibleInRows || !parentColumn.visibleInRows)
      return { kind: "unsupportedKey" };
    const childValue = `snapshot_row.${identifier(childColumn.name)}`;
    const valueAlias = `key_${position}`;
    childValues.push(`${childValue} AS ${valueAlias}`);
    nullChecks.push(`${childValue} IS NULL`);
    const collation = implicitKeyIndex?.[position]?.collation;
    // A reference without column names uses the PK index's collations, which
    // can differ from the corresponding column declarations.
    const parentCollation = collation
      ? ` COLLATE ${identifier(collation)}`
      : "";
    matches.push(
      `parent_row.${identifier(parentColumn.name)}${parentCollation} = +source_key.${valueAlias}`,
    );
  }

  const childSource = snapshotRowSource(database, child, filter, childColumns);
  const sourceRow = `${childSource.sql} LIMIT 1 OFFSET ?`;
  const parameters = [...childSource.parameters, rowIndex];
  const hasNull = database.exec(
    `SELECT ${nullChecks.join(" OR ")} ${sourceRow}`,
    parameters,
  )[0]?.values[0]?.[0];
  if (hasNull === 1) return { kind: "nullKey" };
  if (hasNull !== 0) return { kind: "failed" };

  // Unary + keeps the raw child value and lets only the parent's affinity apply.
  const table = readTableSelection(
    database,
    parent.name,
    {
      alias: "parent_row",
      sql: `FROM (
      SELECT ${childValues.join(", ")} ${sourceRow}
    ) AS source_key
    CROSS JOIN main.${identifier(parent.name)} AS parent_row
    WHERE ${matches.join(" AND ")}`,
      parameters,
    },
    1,
    parentColumns,
  );

  if (table.moreRows) return { kind: "ambiguous" };
  try {
    // Preparing the pragma checks key declarations without scanning all child
    // rows. A candidate can match even when SQLite rejects its unique index.
    database
      .prepare(`EXPLAIN PRAGMA main.foreign_key_check(${identifier(child)})`)
      .free();
  } catch {
    return { kind: "invalidKey" };
  }
  return table.rows.length === 1
    ? { kind: "found", table }
    : { kind: "orphaned" };
}
