import init from "sql.js/dist/sql-wasm-inline.js";
import type { Database } from "sql.js";
import {
  displayNames,
  readTable,
  readTables,
  type SnapshotTable,
} from "./snapshotData.ts";

export type SnapshotRequest =
  | { kind: "open"; bytes: ArrayBuffer; preferredTable?: string }
  | { kind: "table"; index: number };

export type TableCatalog = {
  names: { label: string; id: string }[];
  moreTables: boolean;
};

export type SnapshotReply =
  | {
      kind: "opened";
      catalog: TableCatalog;
      selected: number;
      table: SnapshotTable | null;
    }
  | { kind: "table"; table: SnapshotTable | null }
  | { kind: "failed" };

let database: Database | undefined;
let tableNames: string[] = [];

function tryReadTable(source: Database, name: string): SnapshotTable | null {
  try {
    return readTable(source, name);
  } catch {
    return null;
  }
}

async function tableId(name: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(name),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function reply(message: SnapshotReply) {
  self.postMessage(message);
}

self.onmessage = async ({ data }: MessageEvent<SnapshotRequest>) => {
  if (data.kind === "open") {
    try {
      const sqlite = await init({ useOldExtensionFunctions: false });
      database = new sqlite.Database(new Uint8Array(data.bytes));
      database.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
      const { names, moreTables } = readTables(database);
      tableNames = names;
      const labels = displayNames(names);
      const choices = await Promise.all(
        names.map(async (name, index) => ({
          label: labels[index],
          id: await tableId(name),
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
        table: names.length ? tryReadTable(database, names[selected]) : null,
      });
    } catch {
      database?.close();
      database = undefined;
      tableNames = [];
      reply({ kind: "failed" });
    }
  } else if (data.kind === "table") {
    const name = tableNames[data.index];
    reply({
      kind: "table",
      table:
        database && typeof name === "string"
          ? tryReadTable(database, name)
          : null,
    });
  }
};
