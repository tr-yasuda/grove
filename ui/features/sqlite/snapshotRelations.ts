import type { Database } from "sql.js";
import {
  displayNames,
  foldSqliteIdentifier,
  identifier,
  primaryKeyColumnNames,
  readPrimaryKeyIndex,
  readSnapshotColumns,
  readSnapshotTableInfo,
} from "./snapshotData.ts";

const MAX_FOREIGN_KEYS_PER_DIRECTION = 32;
const MAX_COLUMN_PAIRS_PER_KEY = 24;
const PARENT_LABEL_PREFIX_CHARS = 32;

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
  parentNameExcerpt?: string;
};
export type SnapshotRelationList = {
  keys: SnapshotForeignKey[];
  more: boolean;
};
export type SnapshotRelations = {
  outgoing: SnapshotRelationList;
  incoming: SnapshotRelationList;
};

export function readForeignKeyDeclarations(
  database: Database,
  table: string,
  keyLimit = MAX_FOREIGN_KEYS_PER_DIRECTION,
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

export function referencedColumnNames(
  key: DeclaredForeignKey,
  primaryKey?: string[],
) {
  return key.columns.map(({ to }, index) =>
    to === null && primaryKey?.length === key.columnCount
      ? primaryKey[index]
      : to,
  );
}

function describeForeignKey(
  key: DeclaredForeignKey,
  table: RelatedTable,
  source: ColumnMetadata,
  target?: ColumnMetadata,
): SnapshotForeignKey {
  const referencesPrimaryKey = key.columns.some(({ to }) => to === null);
  const targets = referencedColumnNames(key, target?.primaryKey);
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
  name: string,
  type: string | undefined,
): RelatedTable {
  const label = displayNames([name])[0];
  if (type === undefined) return { kind: "missing", label };
  return type === "table" && !foldSqliteIdentifier(name).startsWith("sqlite_")
    ? { kind: "omitted", label }
    : { kind: "unsupported", label };
}

function parentNameExcerpts(names: string[]) {
  const groups = new Map<string, string[]>();
  for (const name of [...new Set(names)].sort()) {
    const prefix = displayNames([name])[0]
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, PARENT_LABEL_PREFIX_CHARS);
    const group = groups.get(prefix);
    if (group) group.push(name);
    else groups.set(prefix, [name]);
  }

  const excerpts = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Long options can clip even without explicit label shortening. The
    // differences between adjacent sorted names are enough to distinguish
    // every name in a group without sending the full identifiers to the UI.
    const offsets = new Set<number>();
    for (let i = 1; i < group.length; i++) {
      const previous = group[i - 1];
      const name = group[i];
      let offset = 0;
      while (
        offset < previous.length &&
        previous.codePointAt(offset) === name.codePointAt(offset)
      ) {
        offset += (previous.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
      }
      offsets.add(offset);
    }
    const context = Math.max(2, Math.floor(24 / offsets.size));
    const positions = [...offsets].sort((left, right) => left - right);
    for (const name of group) {
      const parts = positions.map((offset) => {
        const start = Math.max(0, Math.min(offset, name.length) - context);
        const end = Math.min(name.length, offset + context);
        const fragment = name
          .slice(start, end)
          .replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu, "")
          .replace(
            /[\\\s\p{Cc}\p{Cf}]/gu,
            (char) => `\\u{${char.codePointAt(0)?.toString(16)}}`,
          );
        return `${start > 0 ? "…" : ""}${fragment}${end < name.length ? "…" : ""}`;
      });
      excerpts.set(name, parts.join(" "));
    }
  }
  return excerpts;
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
    const columns = readSnapshotColumns(database, name);
    for (const column of columns)
      labels.set(foldSqliteIdentifier(column.name), column.label);
    const primaryKey =
      readPrimaryKeyIndex(database, name)?.map(({ column }) => column) ??
      primaryKeyColumnNames(columns);
    const metadata = { labels, primaryKey };
    cachedColumns.set(foldedName, metadata);
    return metadata;
  }
  const table = names[tableIndex];
  const declarations = readForeignKeyDeclarations(database, table);
  const references = declarations.keys.map((key) => {
    const index = indexByName.get(foldSqliteIdentifier(key.parentName));
    const unlisted =
      index === undefined
        ? readSnapshotTableInfo(database, key.parentName)
        : undefined;
    const parentName =
      index === undefined ? (unlisted?.name ?? key.parentName) : names[index];
    const relatedTable: RelatedTable =
      index === undefined
        ? classifyUnlistedTable(parentName, unlisted?.type)
        : index === tableIndex
          ? { kind: "self" }
          : { kind: "listed", index };
    const target =
      relatedTable.kind === "missing" || relatedTable.kind === "unsupported"
        ? undefined
        : columnsFor(parentName);
    return {
      parentName,
      relation: describeForeignKey(
        key,
        relatedTable,
        columnsFor(table),
        target,
      ),
    };
  });
  const nameExcerpts = parentNameExcerpts(
    references.map(({ parentName }) => parentName),
  );
  const outgoing = references.map(({ parentName, relation }) => {
    const parentNameExcerpt = nameExcerpts.get(parentName);
    return parentNameExcerpt === undefined
      ? relation
      : { ...relation, parentNameExcerpt };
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
