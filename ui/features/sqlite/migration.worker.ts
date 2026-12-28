import init from "sql.js/dist/sql-wasm-inline.js";
import {
  trySnapshotMigration,
  type MigrationReply,
  type MigrationRequest,
} from "./snapshotMigration.ts";

self.onmessage = async ({ data }: MessageEvent<MigrationRequest>) => {
  let reply: MigrationReply;
  try {
    const sqlite = await init({ useOldExtensionFunctions: false });
    reply = trySnapshotMigration(sqlite, data);
  } catch {
    reply = { kind: "failed" };
  }
  self.postMessage(reply);
};
