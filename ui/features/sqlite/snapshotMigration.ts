import type { Database, SqlJsStatic } from "sql.js";
import type { SnapshotSide } from "../../../src/modules/preview/sqliteSnapshot.ts";
import {
  compareSchemas,
  readSchema,
  type SchemaChange,
} from "./snapshotSchema.ts";

const MAX_SQLITE_ERROR_CHARACTERS = 512;
const MAX_FOREIGN_KEY_VIOLATIONS = 1_000;
const MIGRATION_SQLITE_HEAP_BYTES = 64 * 1024 * 1024;

export type MigrationRequest = { source: string; bytes: ArrayBuffer };

export type ForeignKeyCheck =
  | { kind: "counted" | "limit"; count: number }
  | { kind: "failed"; count: number; message: string };

type BeforeChecks = { foreignKeysBefore: ForeignKeyCheck };
type CompleteChecks = BeforeChecks & { foreignKeysAfter: ForeignKeyCheck };

type ExecutionFailure =
  | { kind: "statementFailed"; statement: number; message: string }
  | { kind: "uncommitted" }
  | { kind: "transactionCheckFailed"; message: string };

export type MigrationReply =
  | ({ kind: "compared"; changes: SchemaChange[] } & CompleteChecks)
  | ({
      kind: "schemaUnavailable";
      reason: "limit" | "invalid";
      side: SnapshotSide;
    } & CompleteChecks)
  | (ExecutionFailure & BeforeChecks)
  | { kind: "failed" }
  | { kind: "invalidSource" };

function sqliteMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    MAX_SQLITE_ERROR_CHARACTERS,
  );
}

function readMigrationSchema(database: Database) {
  try {
    return readSchema(database);
  } catch {
    return { kind: "invalid" } as const;
  }
}

function checkForeignKeys(database: Database): ForeignKeyCheck {
  let count = 0;
  try {
    const check = database.prepare("PRAGMA main.foreign_key_check");
    try {
      while (check.step()) {
        if (++count > MAX_FOREIGN_KEY_VIOLATIONS)
          return { kind: "limit", count };
      }
    } finally {
      check.free();
    }
    return { kind: "counted", count };
  } catch (error) {
    return { kind: "failed", count, message: sqliteMessage(error) };
  }
}

function executeStatements(
  database: Database,
  source: string,
): ExecutionFailure | undefined {
  let nextStatement = 1;
  try {
    for (const statement of database.iterateStatements(source)) {
      while (statement.step()) {
        // Finish result-producing statements before checking transaction state.
      }
      nextStatement++;
    }
  } catch (error) {
    return {
      kind: "statementFailed",
      statement: nextStatement,
      message: sqliteMessage(error),
    };
  }
  try {
    database.run("BEGIN DEFERRED");
    database.run("ROLLBACK");
  } catch (error) {
    const message = sqliteMessage(error);
    return message === "cannot start a transaction within a transaction"
      ? { kind: "uncommitted" }
      : { kind: "transactionCheckFailed", message };
  }
}

export function trySnapshotMigration(
  sqlite: SqlJsStatic,
  { source, bytes }: MigrationRequest,
): MigrationReply {
  // sqlite3_prepare_v2 treats NUL as the end of the SQL text.
  if (source.includes("\0")) return { kind: "invalidSource" };
  try {
    const database = new sqlite.Database(new Uint8Array(bytes));
    try {
      database.run(`
        PRAGMA hard_heap_limit = ${MIGRATION_SQLITE_HEAP_BYTES};
        PRAGMA trusted_schema = OFF;
        PRAGMA foreign_keys = ON;
      `);
      const before = readMigrationSchema(database);
      const foreignKeysBefore = checkForeignKeys(database);

      const executionError = executeStatements(database, source);
      if (executionError) return { ...executionError, foreignKeysBefore };

      const after = readMigrationSchema(database);
      const checks = {
        foreignKeysBefore,
        foreignKeysAfter: checkForeignKeys(database),
      };
      if (before.kind !== "catalog")
        return {
          kind: "schemaUnavailable",
          reason: before.kind,
          side: "before",
          ...checks,
        };
      if (after.kind !== "catalog")
        return {
          kind: "schemaUnavailable",
          reason: after.kind,
          side: "after",
          ...checks,
        };
      return {
        kind: "compared",
        changes: compareSchemas(before.objects, after.objects),
        ...checks,
      };
    } finally {
      database.close();
    }
  } catch {
    return { kind: "failed" };
  }
}
