import type { Database } from "sql.js";
import {
  displayNames,
  foldSqliteIdentifier,
  identifier,
  readSnapshotColumns,
} from "./snapshotData.ts";

const MAX_FOREIGN_KEYS_PER_DIRECTION = 32;
const MAX_COLUMN_PAIRS_PER_KEY = 24;

type ColumnPair = { from: string; to: string | null };
type DeclaredForeignKey = {
  parentName: string;
  columns: ColumnPair[];
  columnCount: number;
};
type RelatedTable =
  | { kind: "listed"; index: number }
  | { kind: "self" }
  | { kind: "missing" | "omitted" | "unsupported"; label: string };
export type SnapshotForeignKey = {
  table: RelatedTable;
  columns: ColumnPair[];
  moreColumns: boolean;
  referencesPrimaryKey: boolean;
};
export type SnapshotRelationList = {
  keys: SnapshotForeignKey[];
  more: boolean;
};
export type SnapshotRelations = {
  outgoing: SnapshotRelationList;
  incoming: SnapshotRelationList;
};

function readForeignKeyDeclarations(
  database: Database,
  table: string,
  keyLimit: number,
  foldedParent?: string,
) {
  const keys = new Map<number, DeclaredForeignKey>();
  const statement = database.prepare(
    `PRAGMA main.foreign_key_list(${identifier(table)})`,
  );
  let more = false;
  try {
    while (statement.step()) {
      const [id, position, parentName, from, to] = statement.get();
      if (
        typeof id !== "number" ||
        typeof position !== "number" ||
        typeof parentName !== "string" ||
        typeof from !== "string" ||
        (to !== null && typeof to !== "string")
      ) {
        throw Error("Invalid SQLite foreign key metadata");
      }
      if (
        foldedParent !== undefined &&
        foldSqliteIdentifier(parentName) !== foldedParent
      )
        continue;
      let key = keys.get(id);
      if (!key) {
        if (keys.size === keyLimit) {
          // SQLite emits each foreign key's column pairs together.
          more = true;
          break;
        }
        key = { parentName, columns: [], columnCount: 0 };
        keys.set(id, key);
      }
      if (position < MAX_COLUMN_PAIRS_PER_KEY)
        key.columns[position] = { from, to };
      key.columnCount++;
    }
  } finally {
    statement.free();
  }
  return { keys: [...keys.values()], more };
}

type ColumnMetadata = { labels: Map<string, string>; primaryKey: string[] };

function columnLabels(names: (string | null)[], metadata?: ColumnMetadata) {
  const namesWithoutMetadata = [...new Set(names)]
    .filter((name) => name !== null)
    .filter((name) => !metadata?.labels.has(foldSqliteIdentifier(name)));
  const fallbackLabels = displayNames(namesWithoutMetadata);
  const fallbackByName = new Map(
    namesWithoutMetadata.map((name, index) => [name, fallbackLabels[index]]),
  );
  return names.map((name) =>
    name === null
      ? null
      : (metadata?.labels.get(foldSqliteIdentifier(name)) ??
        fallbackByName.get(name) ??
        name),
  );
}

function describeForeignKey(
  key: DeclaredForeignKey,
  table: RelatedTable,
  source: ColumnMetadata,
  target?: ColumnMetadata,
): SnapshotForeignKey {
  const referencesPrimaryKey = key.columns.some(({ to }) => to === null);
  const primaryKey = target?.primaryKey;
  const targets = key.columns.map(({ to }, index) =>
    to === null && primaryKey?.length === key.columnCount
      ? primaryKey[index]
      : to,
  );
  const fromLabels = columnLabels(
    key.columns.map(({ from }) => from),
    source,
  );
  const toLabels = columnLabels(targets, target);
  return {
    table,
    columns: key.columns.map(({ from }, index) => ({
      from: fromLabels[index] ?? from,
      to: toLabels[index],
    })),
    moreColumns: key.columnCount > key.columns.length,
    referencesPrimaryKey,
  };
}

function classifyUnlistedTable(
  database: Database,
  parentName: string,
): RelatedTable {
  const row = database.exec(
    `PRAGMA main.table_list(${identifier(parentName)})`,
  )[0]?.values[0];
  const [, name, type] = row ?? [];
  if (typeof name !== "string") {
    return { kind: "missing", label: displayNames([parentName])[0] };
  }
  const label = displayNames([name])[0];
  return type === "table" && !foldSqliteIdentifier(name).startsWith("sqlite_")
    ? { kind: "omitted", label }
    : { kind: "unsupported", label };
}

export function readForeignKeys(
  database: Database,
  names: string[],
  tableIndex: number,
): SnapshotRelations {
  const indexByName = new Map(
    names.map((name, index) => [foldSqliteIdentifier(name), index]),
  );
  const cachedColumns = new Map<string, ColumnMetadata>();
  function columnsFor(name: string) {
    const foldedName = foldSqliteIdentifier(name);
    const existing = cachedColumns.get(foldedName);
    if (existing) return existing;
    const labels = new Map<string, string>();
    const primaryKey: string[] = [];
    for (const column of readSnapshotColumns(database, name)) {
      labels.set(foldSqliteIdentifier(column.name), column.label);
      if (column.primaryKeyOrder > 0)
        primaryKey[column.primaryKeyOrder - 1] = column.name;
    }
    const metadata = { labels, primaryKey };
    cachedColumns.set(foldedName, metadata);
    return metadata;
  }
  const table = names[tableIndex];
  const declarations = readForeignKeyDeclarations(
    database,
    table,
    MAX_FOREIGN_KEYS_PER_DIRECTION,
  );
  const outgoing = declarations.keys.map((key) => {
    const index = indexByName.get(foldSqliteIdentifier(key.parentName));
    const relatedTable: RelatedTable =
      index === undefined
        ? classifyUnlistedTable(database, key.parentName)
        : index === tableIndex
          ? { kind: "self" }
          : { kind: "listed", index };
    const target =
      relatedTable.kind === "missing" || relatedTable.kind === "unsupported"
        ? undefined
        : columnsFor(key.parentName);
    return describeForeignKey(key, relatedTable, columnsFor(table), target);
  });

  const incoming: SnapshotForeignKey[] = [];
  let moreIncoming = false;
  const foldedTable = foldSqliteIdentifier(table);
  for (const [index, source] of names.entries()) {
    const remaining = MAX_FOREIGN_KEYS_PER_DIRECTION - incoming.length;
    const declared = readForeignKeyDeclarations(
      database,
      source,
      remaining,
      foldedTable,
    );
    const relatedTable: RelatedTable =
      index === tableIndex ? { kind: "self" } : { kind: "listed", index };
    for (const key of declared.keys)
      incoming.push(
        describeForeignKey(
          key,
          relatedTable,
          columnsFor(source),
          columnsFor(table),
        ),
      );
    if (declared.more) {
      moreIncoming = true;
      break;
    }
  }
  return {
    outgoing: { keys: outgoing, more: declarations.more },
    incoming: { keys: incoming, more: moreIncoming },
  };
}
