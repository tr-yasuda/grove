import init from "sql.js/dist/sql-wasm-inline.js";
import type { Database } from "sql.js";
import { readTables, snapshotTableId } from "./snapshotData.ts";
import {
  SnapshotGroupSelection,
  type GroupSelectionRequest,
  type SnapshotGroupList,
  type SnapshotGroupBytes,
  type SnapshotGroupRows,
} from "./snapshotGroups.ts";

const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const SQLITE_GROUP_HEAP_BYTES = 64 * 1024 * 1024;

export type GroupsOpen = {
  kind: "openGroups";
  bytes: ArrayBuffer;
  tableIndex: number;
  tableId: string;
};
export type GroupsRequest = GroupsOpen | GroupSelectionRequest;
export type GroupsReply =
  | { kind: "columns"; labels: string[] }
  | SnapshotGroupList
  | SnapshotGroupBytes
  | SnapshotGroupRows
  | { kind: "failed" };

let started = false;
let database: Database | undefined;
let selection: SnapshotGroupSelection | undefined;

self.onmessage = async ({ data }: MessageEvent<GroupsRequest>) => {
  try {
    let result: GroupsReply;
    if (data.kind === "openGroups") {
      if (started || data.bytes.byteLength > MAX_SNAPSHOT_BYTES)
        throw Error("Invalid SQLite snapshot");
      started = true;
      const sqlite = await init({ useOldExtensionFunctions: false });
      database = new sqlite.Database(new Uint8Array(data.bytes));
      database.run(`
        PRAGMA trusted_schema = OFF;
        PRAGMA query_only = ON;
        PRAGMA temp_store = MEMORY;
        PRAGMA hard_heap_limit = ${SQLITE_GROUP_HEAP_BYTES};
      `);
      const { names } = readTables(database);
      const table = names[data.tableIndex];
      if (
        table === undefined ||
        (await snapshotTableId(table)) !== data.tableId
      )
        throw Error("SQLite snapshot table does not match the preview");
      selection = new SnapshotGroupSelection(database, table);
      result = {
        kind: "columns",
        labels: selection.columns.map(({ label }) => label),
      };
    } else if (selection) {
      result = selection.read(data);
    } else {
      throw Error("SQLite snapshot not opened");
    }
    self.postMessage(result);
  } catch {
    database?.close();
    database = undefined;
    selection = undefined;
    self.postMessage({ kind: "failed" } satisfies GroupsReply);
  }
};
