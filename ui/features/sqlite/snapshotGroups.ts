import type { Database, SqlValue } from "sql.js";
import {
  displayedColumns,
  identifier,
  MAX_TABLE_ROWS,
  MAX_TEXT_BYTES,
  readCell,
  readSnapshotColumns,
  readSnapshotRows,
  selectCell,
  snapshotRowOrder,
  snapshotTextDecoder,
  type SnapshotCell,
  type SnapshotRows,
} from "./snapshotData.ts";

export const SNAPSHOT_GROUP_PAGE_SIZE = MAX_TABLE_ROWS;
export const SNAPSHOT_GROUP_BYTE_PAGE_SIZE = 256;
type StorageType = "null" | "integer" | "real" | "text" | "blob";

export type SnapshotGroup = {
  index: number;
  type: StorageType;
  value: SnapshotCell;
  byteLength: number | null;
  matchedRows: number;
};

export type SnapshotGroupList = {
  kind: "groups";
  column: number;
  offset: number;
  totalRows: number;
  nullRows: number;
  groups: SnapshotGroup[];
  more: boolean;
};

export type SnapshotGroupRows = {
  kind: "rows";
  index: number;
  offset: number;
  table: SnapshotRows;
};

export type SnapshotGroupBytes = {
  kind: "valueBytes";
  index: number;
  offset: number;
  hex: string;
};

export type GroupSelectionRequest =
  | { kind: "group"; column: number; offset: number }
  | {
      kind: "rows" | "valueBytes";
      column: number;
      index: number;
      offset: number;
    };

function count(value: SqlValue | undefined) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid SQLite group count");
  return value;
}

function storageType(value: SqlValue): StorageType {
  switch (value) {
    case "null":
    case "integer":
    case "real":
    case "text":
    case "blob":
      return value;
    default:
      throw Error("Invalid SQLite storage class");
  }
}

function groupQuery(
  projection: string,
  source: string,
  reference: string,
  key: string,
) {
  // Keeping the projection in the aggregate SELECT avoids materializing full
  // group keys again when a value is close to the snapshot size limit.
  return `SELECT ${projection}
    ${source}
    GROUP BY typeof(${reference}), ${key}
    ORDER BY count(*) DESC, typeof(${reference}), ${key}
    LIMIT ? OFFSET ?`;
}

export class SnapshotGroupSelection {
  readonly columns;
  private page: SnapshotGroupList | undefined;
  private readonly database: Database;
  private readonly table: string;
  private readonly tableColumns;

  constructor(database: Database, table: string) {
    this.database = database;
    this.table = table;
    this.tableColumns = readSnapshotColumns(database, table);
    this.columns = this.tableColumns.filter(
      ({ visibleInRows }) => visibleInRows,
    );
  }

  read(
    request: GroupSelectionRequest,
  ): SnapshotGroupList | SnapshotGroupRows | SnapshotGroupBytes {
    const column = this.columns[request.column];
    if (
      !Number.isInteger(request.column) ||
      !column ||
      !Number.isSafeInteger(request.offset) ||
      request.offset < 0 ||
      request.offset %
        (request.kind === "valueBytes"
          ? SNAPSHOT_GROUP_BYTE_PAGE_SIZE
          : SNAPSHOT_GROUP_PAGE_SIZE) !==
        0
    )
      throw Error("Invalid SQLite group selection");

    const { database, table } = this;
    const source = `FROM main.${identifier(table)} AS snapshot_row`;
    const reference = `snapshot_row.${identifier(column.name)}`;
    // SQLite's column affinity and collation can merge different logical values.
    // Compare TEXT as stored bytes, including embedded NUL and invalid encoding.
    const key = `(CASE typeof(${reference}) WHEN 'text' THEN CAST(${reference} AS BLOB)
      ELSE +${reference} END) COLLATE BINARY`;
    const { offset } = request;

    if (request.kind === "group") {
      const previousPage = this.page;
      this.page = undefined;
      const totals =
        previousPage?.column === request.column
          ? [previousPage.totalRows, previousPage.nullRows]
          : database.exec(
              `SELECT count(*), count(*) - count(${reference}) ${source}`,
            )[0]?.values[0];
      const totalRows = count(totals?.[0]);
      const nullRows = count(totals?.[1]);

      const values =
        database.exec(
          groupQuery(
            `typeof(${reference}), count(*),
            CASE typeof(${reference})
              WHEN 'text' THEN length(CAST(${reference} AS BLOB))
              WHEN 'blob' THEN length(${reference})
            END,
            CASE typeof(${reference})
              WHEN 'text' THEN substr(CAST(${reference} AS BLOB), 1, ${MAX_TEXT_BYTES + 1})
              WHEN 'blob' THEN length(${reference})
              WHEN 'integer' THEN CAST(${reference} AS TEXT)
              ELSE +${reference}
            END`,
            source,
            reference,
            key,
          ),
          [SNAPSHOT_GROUP_PAGE_SIZE + 1, offset],
        )[0]?.values ?? [];
      const decoder = snapshotTextDecoder(database);
      const groups = values
        .slice(0, SNAPSHOT_GROUP_PAGE_SIZE)
        .map(([rawType, matchedRows, byteLength, value], index) => {
          const type = storageType(rawType);
          return {
            index: offset + index,
            type,
            value: readCell(type, value, decoder),
            byteLength: byteLength === null ? null : count(byteLength),
            matchedRows: count(matchedRows),
          };
        });
      const page: SnapshotGroupList = {
        kind: "groups",
        column: request.column,
        offset,
        totalRows,
        nullRows,
        groups,
        more: values.length > SNAPSHOT_GROUP_PAGE_SIZE,
      };
      this.page = page;
      return page;
    }

    const displayed =
      this.page?.column === request.column
        ? this.page.groups.find(({ index }) => index === request.index)
        : undefined;
    if (!displayed) throw Error("SQLite group is no longer displayed");

    if (request.kind === "valueBytes") {
      if (displayed.byteLength === null || offset >= displayed.byteLength)
        throw Error("Invalid SQLite value byte range");
      const hex = database.exec(
        groupQuery(`hex(substr(${key}, ?, ?))`, source, reference, key),
        [offset + 1, SNAPSHOT_GROUP_BYTE_PAGE_SIZE, 1, request.index],
      )[0]?.values[0]?.[0];
      if (
        typeof hex !== "string" ||
        hex.length !==
          Math.min(
            SNAPSHOT_GROUP_BYTE_PAGE_SIZE,
            displayed.byteLength - offset,
          ) *
            2
      )
        throw Error("Missing SQLite group value bytes");
      return { kind: "valueBytes", index: request.index, offset, hex };
    }

    if (offset >= displayed.matchedRows)
      throw Error("Invalid SQLite group row range");

    // Pass only the selected key through sql.js. An INTEGER would otherwise
    // lose precision when sql.js retrieves it as a JavaScript number.
    const integer = displayed.type === "integer";
    const projectionKey = integer ? `CAST(${reference} AS TEXT)` : key;
    const [selectedType, selectedKey] =
      database.exec(
        groupQuery(
          `typeof(${reference}), ${projectionKey}`,
          source,
          reference,
          key,
        ),
        [1, request.index],
      )[0]?.values[0] ?? [];
    if (selectedType !== displayed.type)
      throw Error("SQLite group type changed");
    switch (displayed.type) {
      case "integer":
        if (typeof selectedKey !== "string" || !/^-?[0-9]+$/u.test(selectedKey))
          throw Error("Invalid SQLite integer group");
        break;
      case "real":
        if (typeof selectedKey !== "number" || Number.isNaN(selectedKey))
          throw Error("Invalid SQLite real group");
        break;
      case "text":
      case "blob":
        if (
          !(selectedKey instanceof Uint8Array) ||
          selectedKey.byteLength !== displayed.byteLength
        )
          throw Error("Invalid SQLite byte group");
        break;
      case "null":
        if (selectedKey !== null) throw Error("Invalid SQLite NULL group");
        break;
    }

    const { tableColumns } = this;
    const shownColumns = displayedColumns(tableColumns, column);
    const projection = shownColumns
      .map(({ name }) => selectCell("snapshot_row", name))
      .join(", ");
    const order = snapshotRowOrder(database, table, tableColumns) ?? projection;
    // A table can hide every rowid alias. Ties in the displayed projection
    // then have identical cells, so pages still show the same sequence.
    const sql = `SELECT ${projection} ${source}
      WHERE typeof(${reference}) = ?
        AND ${key} IS ${integer ? "CAST(? AS INTEGER)" : "?"}
      ORDER BY ${order}
      LIMIT ? OFFSET ?`;
    const matching = readSnapshotRows(
      database,
      sql,
      [displayed.type, selectedKey, SNAPSHOT_GROUP_PAGE_SIZE + 1, offset],
      shownColumns,
      SNAPSHOT_GROUP_PAGE_SIZE,
    );
    const expectedRows = Math.min(
      SNAPSHOT_GROUP_PAGE_SIZE,
      displayed.matchedRows - offset,
    );
    if (
      matching.rows.length !== expectedRows ||
      matching.moreRows !== offset + expectedRows < displayed.matchedRows
    )
      throw Error("SQLite group no longer matches the displayed count");
    return {
      kind: "rows",
      index: request.index,
      offset,
      table: {
        ...matching,
        omittedColumns: tableColumns.length !== shownColumns.length,
      },
    };
  }
}
