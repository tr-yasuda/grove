import init from "sql.js/dist/sql-wasm-inline.js";
import { expect, it } from "vitest";
import { trySnapshotMigration } from "./snapshotMigration.ts";

const sqlite = await init({ useOldExtensionFunctions: false });

function trial(source: string, initialSql = "") {
  const snapshot = new sqlite.Database();
  try {
    snapshot.run(initialSql);
    return trySnapshotMigration(sqlite, {
      source,
      bytes: Uint8Array.from(snapshot.export()).buffer,
    });
  } finally {
    snapshot.close();
  }
}

it("途中の UNIQUE 制約違反で後続の文を実行せず失敗した文を報告する", () => {
  expect(
    trial(
      "ALTER TABLE orders ADD COLUMN total INTEGER; INSERT INTO orders VALUES (1, 10); INSERT INTO orders VALUES (2, 20);",
      "CREATE TABLE orders (id INTEGER PRIMARY KEY); INSERT INTO orders VALUES (1);",
    ),
  ).toMatchObject({
    kind: "statementFailed",
    statement: 2,
    message: "UNIQUE constraint failed: orders.id",
  });
});

it("文をすべて消費した後に開いたままのトランザクションを検出する", () => {
  expect(trial("BEGIN; CREATE TABLE orders (id);")).toMatchObject({
    kind: "uncommitted",
  });
  expect(trial("SAVEPOINT migration; CREATE TABLE orders (id);")).toMatchObject(
    {
      kind: "uncommitted",
    },
  );
  expect(
    trial(
      "BEGIN; CREATE TABLE orders (id); INSERT INTO orders VALUES (1), (2) RETURNING id; COMMIT;",
    ),
  ).toMatchObject({
    kind: "compared",
    changes: [{ kind: "added", type: "table", name: "orders" }],
  });
});

const foreignKeySchema = `
  PRAGMA foreign_keys = OFF;
  CREATE TABLE parent (id INTEGER PRIMARY KEY);
  CREATE TABLE child (parent_id INTEGER REFERENCES parent (id));
`;

it("試行開始時に外部キーを有効にし、前後の違反件数と検査不能を区別する", () => {
  expect(
    trial("INSERT INTO child VALUES (1);", foreignKeySchema),
  ).toMatchObject({
    kind: "statementFailed",
    message: "FOREIGN KEY constraint failed",
    foreignKeysBefore: { kind: "counted", count: 0 },
  });
  expect(
    trial(
      "PRAGMA foreign_keys = OFF; INSERT INTO child VALUES (2);",
      foreignKeySchema + "INSERT INTO child VALUES (1);",
    ),
  ).toMatchObject({
    kind: "compared",
    foreignKeysBefore: { kind: "counted", count: 1 },
    foreignKeysAfter: { kind: "counted", count: 2 },
    changes: [],
  });

  const mismatch = foreignKeySchema.replace("INTEGER PRIMARY KEY", "INTEGER");
  expect(
    trial("CREATE UNIQUE INDEX parents_by_id ON parent(id);", mismatch),
  ).toMatchObject({
    kind: "compared",
    foreignKeysBefore: {
      kind: "failed",
      message: expect.stringContaining("foreign key mismatch"),
    },
    foreignKeysAfter: { kind: "counted", count: 0 },
  });
  expect(
    trial(
      "CREATE TABLE broken (parent_id REFERENCES parent (missing));",
      foreignKeySchema,
    ),
  ).toMatchObject({
    kind: "compared",
    foreignKeysBefore: { kind: "counted", count: 0 },
    foreignKeysAfter: {
      kind: "failed",
      message: expect.stringContaining("foreign key mismatch"),
    },
  });
  expect(
    trial(
      "DELETE FROM child;",
      foreignKeySchema +
        "WITH RECURSIVE ids(id) AS (VALUES (1) UNION ALL SELECT id + 1 FROM ids WHERE id < 1001) INSERT INTO child SELECT id FROM ids;",
    ),
  ).toMatchObject({
    kind: "compared",
    foreignKeysBefore: { kind: "limit", count: 1001 },
    foreignKeysAfter: { kind: "counted", count: 0 },
    changes: [],
  });
});

it("NUL で SQL の後半が無視される入力を拒否する", () => {
  expect(trial("CREATE TABLE first (id);\0CREATE TABLE second (id);")).toEqual({
    kind: "invalidSource",
  });
});

it("SQL が SQLite のヒープ上限を引き上げたり解除したりできない", () => {
  expect(
    trial(
      "PRAGMA hard_heap_limit = 134217728; PRAGMA hard_heap_limit = 0; SELECT randomblob(67108865);",
    ),
  ).toMatchObject({
    kind: "statementFailed",
    statement: 3,
    message: "out of memory",
  });
});

it("スキーマの比較上限に達しても前後の外部キー検査を返す", () => {
  expect(
    trial(
      `CREATE VIEW large_definition AS SELECT '${"x".repeat(65_536)}';`,
      foreignKeySchema + "INSERT INTO child VALUES (1);",
    ),
  ).toMatchObject({
    kind: "schemaUnavailable",
    side: "after",
    reason: "limit",
    foreignKeysBefore: { kind: "counted", count: 1 },
    foreignKeysAfter: { kind: "counted", count: 1 },
  });
});
