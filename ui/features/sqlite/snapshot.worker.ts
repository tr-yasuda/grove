import init from "sql.js/dist/sql-wasm-inline.js";
import type { Database } from "sql.js";
import {
  displayNames,
  readTable,
  readTables,
  snapshotTableId,
  type SnapshotTable,
} from "./snapshotData.ts";
import {
  compareSnapshotRowBytes,
  type RowComparisonReply,
  type RowComparisonRequest,
} from "./snapshotRowComparison.ts";
import type { SnapshotFilter } from "./snapshotFilter.ts";
import {
  readParentRow,
  type ParentRowReply,
  type ParentRowRequest,
} from "./snapshotParentRow.ts";
import {
  readForeignKeys,
  type SnapshotRelations,
} from "./snapshotRelations.ts";

import {
  compareSnapshotSchemaBytes,
  type SchemaReply,
  type SchemaRequest,
} from "./snapshotSchema.ts";

export type SnapshotRequest =
  | { kind: "open"; bytes: ArrayBuffer; preferredTable?: string }
  | { kind: "table"; index: number }
  | { kind: "filter"; index: number; filter: SnapshotFilter | undefined };

export type TableCatalog = {
  names: { label: string; id: string }[];
  moreTables: boolean;
};

export type SnapshotTablePreview = SnapshotTable & {
  foreignKeys: SnapshotRelations | null;
};

export type SnapshotReply =
  | {
      kind: "opened";
      catalog: TableCatalog;
      selected: number;
      table: SnapshotTablePreview | null;
    }
  | { kind: "table"; table: SnapshotTablePreview | null }
  | { kind: "failed" };

export type SnapshotWorkerReply =
  | SnapshotReply
  | { kind: "schemaCompared"; comparison: SchemaReply }
  | { kind: "rowsCompared"; comparison: RowComparisonReply }
  | { kind: "parentRow"; result: ParentRowReply };

const sqliteOptions = { useOldExtensionFunctions: false };
let database: Database | undefined;
let tableNames: string[] = [];

function tryReadTable(
  source: Database,
  index: number,
  filter?: SnapshotFilter,
): SnapshotTablePreview | null {
  const name = tableNames[index];
  if (typeof name !== "string") return null;
  try {
    const table = readTable(source, name, filter);
    try {
      return {
        ...table,
        foreignKeys: readForeignKeys(source, tableNames, index),
      };
    } catch {
      return { ...table, foreignKeys: null };
    }
  } catch {
    return null;
  }
}

function reply(message: SnapshotWorkerReply) {
  self.postMessage(message);
}

self.onmessage = async ({
  data,
}: MessageEvent<
  SnapshotRequest | SchemaRequest | RowComparisonRequest | ParentRowRequest
>) => {
  if (data.kind === "findParentRow") {
    let snapshot: Database | undefined;
    try {
      const sqlite = await init(sqliteOptions);
      snapshot = new sqlite.Database(new Uint8Array(data.bytes));
      snapshot.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
      reply({ kind: "parentRow", result: readParentRow(snapshot, data) });
    } catch {
      reply({ kind: "parentRow", result: { kind: "failed" } });
    } finally {
      snapshot?.close();
    }
    return;
  }
  if (data.kind === "compareSchema") {
    try {
      const sqlite = await init(sqliteOptions);
      reply({
        kind: "schemaCompared",
        comparison: compareSnapshotSchemaBytes(sqlite, data),
      });
    } catch {
      reply({ kind: "schemaCompared", comparison: { kind: "failed" } });
    }
    return;
  }
  if (data.kind === "compareRows") {
    try {
      const sqlite = await init(sqliteOptions);
      reply({
        kind: "rowsCompared",
        comparison: await compareSnapshotRowBytes(sqlite, data),
      });
    } catch {
      reply({ kind: "rowsCompared", comparison: { kind: "failed" } });
    }
    return;
  }
  if (data.kind === "open") {
    try {
      const sqlite = await init(sqliteOptions);
      database = new sqlite.Database(new Uint8Array(data.bytes));
      database.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
      const { names, moreTables } = readTables(database);
      tableNames = names;
      const labels = displayNames(names);
      const choices = await Promise.all(
        names.map(async (name, index) => ({
          label: labels[index],
          id: await snapshotTableId(name),
        })),
      );
      const selected = Math.max(
        0,
        choices.findIndex(({ id }) => id === data.preferredTable),
      );
      reply({
        kind: "opened",
        catalog: { names: choices, moreTables },
        selected,
        table: tryReadTable(database, selected),
      });
    } catch {
      database?.close();
      database = undefined;
      tableNames = [];
      reply({ kind: "failed" });
    }
  } else if (data.kind === "table" || data.kind === "filter") {
    const filter = data.kind === "filter" ? data.filter : undefined;
    reply({
      kind: "table",
      table: database ? tryReadTable(database, data.index, filter) : null,
    });
  }
};
