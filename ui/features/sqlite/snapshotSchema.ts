import type { Database, SqlJsStatic } from "sql.js";
import type { SnapshotSide } from "../../../src/modules/preview/sqliteSnapshot.ts";
import { foldSqliteIdentifier } from "./snapshotData.ts";

// Bound the Worker reply and keep one complete definition viewable at a time.
const MAX_SCHEMA_OBJECTS = 256;
const MAX_SCHEMA_NAME_BYTES = 2 * 1024;
const MAX_SCHEMA_DEFINITION_BYTES = 64 * 1024;
const MAX_SCHEMA_BYTES = 512 * 1024;

const schemaTypes = ["table", "view", "index", "trigger"] as const;
export type SchemaType = (typeof schemaTypes)[number];

type SchemaIdentity = {
  type: SchemaType;
  name: string;
  shadow?: true;
};

type SchemaObject = SchemaIdentity & { definition: string };

export type SchemaChange = SchemaIdentity & {
  kind: "added" | "changed" | "removed";
  before: string | null;
  after: string | null;
};

function readShadowTables(database: Database) {
  const tables = database.prepare("PRAGMA main.table_list");
  const names = new Set<string>();
  try {
    while (tables.step()) {
      const [, name, type] = tables.get();
      if (type === "shadow" && typeof name === "string") names.add(name);
    }
    return names;
  } finally {
    tables.free();
  }
}

export function readSchema(database: Database) {
  const statement = database.prepare(
    `SELECT type, sql IS NULL,
       CASE WHEN length(CAST(name AS BLOB)) <= ? THEN name END,
       CASE WHEN length(CAST(sql AS BLOB)) <= ? THEN sql END,
       length(CAST(sql AS BLOB))
     FROM main.sqlite_schema
     WHERE lower(name) NOT GLOB 'sqlite_*'
       AND (type <> 'index' OR sql IS NOT NULL)
     LIMIT ?`,
    [
      MAX_SCHEMA_NAME_BYTES,
      MAX_SCHEMA_DEFINITION_BYTES,
      MAX_SCHEMA_OBJECTS + 1,
    ],
  );
  const objects: SchemaObject[] = [];
  let totalBytes = 0;
  try {
    while (statement.step()) {
      const [type, definitionMissing, name, definition, bytes] =
        statement.get();
      const schemaType = schemaTypes.find((candidate) => candidate === type);
      if (!schemaType || definitionMissing !== 0 || typeof bytes !== "number") {
        throw Error("Invalid SQLite schema entry");
      }
      totalBytes += bytes;
      if (
        objects.length === MAX_SCHEMA_OBJECTS ||
        totalBytes > MAX_SCHEMA_BYTES ||
        typeof name !== "string" ||
        typeof definition !== "string"
      )
        return { kind: "limit" } as const;
      objects.push({ type: schemaType, name, definition });
    }
  } finally {
    statement.free();
  }

  const shadowTables = readShadowTables(database);
  for (const object of objects) {
    if (object.type === "table" && shadowTables.has(object.name)) {
      object.shadow = true;
    }
  }
  return { kind: "catalog", objects } as const;
}

export function compareSchemas(before: SchemaObject[], after: SchemaObject[]) {
  const key = ({ type, name }: SchemaObject) =>
    type + ":" + foldSqliteIdentifier(name);
  const oldDefinitions = new Map(before.map((object) => [key(object), object]));
  const newDefinitions = new Map(after.map((object) => [key(object), object]));
  const changes: SchemaChange[] = [];
  for (const name of [
    ...new Set([...oldDefinitions.keys(), ...newDefinitions.keys()]),
  ].sort()) {
    const oldObject = oldDefinitions.get(name);
    const newObject = newDefinitions.get(name);
    const object = newObject ?? oldObject;
    if (!object || oldObject?.definition === newObject?.definition) continue;
    const change: SchemaChange = {
      type: object.type,
      name: object.name,
      kind: !oldObject ? "added" : newObject ? "changed" : "removed",
      before: oldObject?.definition ?? null,
      after: newObject?.definition ?? null,
    };
    if (object.shadow) change.shadow = true;
    changes.push(change);
  }
  return changes;
}

export type SchemaRequest = {
  kind: "compareSchema";
  before: ArrayBuffer;
  after: ArrayBuffer;
};

export type SchemaReply =
  | { kind: "compared"; changes: SchemaChange[] }
  | { kind: "limit" | "invalid"; side: SnapshotSide }
  | { kind: "failed" };

export function compareSnapshotSchemaBytes(
  sqlite: SqlJsStatic,
  { before, after }: SchemaRequest,
): SchemaReply {
  function read(bytes: ArrayBuffer) {
    try {
      const database = new sqlite.Database(new Uint8Array(bytes));
      try {
        database.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
        return readSchema(database);
      } finally {
        database.close();
      }
    } catch {
      return { kind: "invalid" } as const;
    }
  }

  const beforeSchema = read(before);
  if (beforeSchema.kind !== "catalog")
    return { kind: beforeSchema.kind, side: "before" };
  const afterSchema = read(after);
  if (afterSchema.kind !== "catalog")
    return { kind: afterSchema.kind, side: "after" };
  return {
    kind: "compared",
    changes: compareSchemas(beforeSchema.objects, afterSchema.objects),
  };
}
