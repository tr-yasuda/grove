import init from "sql.js/dist/sql-wasm-inline.js";
import type { Database } from "sql.js";
import {
  readSnapshotRecord,
  type SnapshotRecordRequest,
  type SnapshotRecordResult,
} from "./snapshotRecord.ts";

const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const SQLITE_RECORD_HEAP_BYTES = 64 * 1024 * 1024;

self.onmessage = async ({ data }: MessageEvent<SnapshotRecordRequest>) => {
  let database: Database | undefined;
  let result: SnapshotRecordResult;
  try {
    if (
      !(data.bytes instanceof ArrayBuffer) ||
      data.bytes.byteLength === 0 ||
      data.bytes.byteLength > MAX_SNAPSHOT_BYTES
    )
      throw Error("Invalid SQLite snapshot");
    const sqlite = await init({ useOldExtensionFunctions: false });
    database = new sqlite.Database(new Uint8Array(data.bytes));
    database.run(`
      PRAGMA trusted_schema = OFF;
      PRAGMA query_only = ON;
      PRAGMA temp_store = MEMORY;
      PRAGMA hard_heap_limit = ${SQLITE_RECORD_HEAP_BYTES};
    `);
    result = readSnapshotRecord(database, data);
  } catch {
    result = { kind: "failed" };
  } finally {
    database?.close();
  }
  self.postMessage(result);
};
