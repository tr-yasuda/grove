import { expect, it } from "vitest";
import init from "sql.js/dist/sql-wasm-inline.js";
import { compareSchemas, readSchema } from "./snapshotSchema.ts";

const sqlite = await init({ useOldExtensionFunctions: false });

function schema(sql: string) {
  const database = new sqlite.Database();
  try {
    database.run(sql);
    return readSchema(database);
  } finally {
    database.close();
  }
}

it("テーブルの追加と削除、ビュー・明示インデックス・トリガーの定義変更を比較する", () => {
  const before = schema(`
    CREATE TABLE orders (id INTEGER PRIMARY KEY, label TEXT UNIQUE);
    CREATE TABLE retired (id);
    CREATE VIEW summaries AS SELECT 'two  spaces' AS label;
    CREATE INDEX orders_label ON orders (label);
    CREATE TRIGGER order_changed AFTER UPDATE ON orders BEGIN SELECT 1; END;
  `);
  const after = schema(`
    CREATE TABLE orders (id INTEGER PRIMARY KEY, label TEXT UNIQUE);
    CREATE TABLE incoming (id);
    CREATE VIEW summaries AS SELECT 'two spaces' AS label;
    CREATE INDEX orders_label ON orders (label DESC);
    CREATE TRIGGER order_changed AFTER UPDATE ON orders BEGIN SELECT 2; END;
  `);
  expect(before.kind).toBe("catalog");
  expect(after.kind).toBe("catalog");
  if (before.kind !== "catalog" || after.kind !== "catalog") return;

  expect(before.objects.map(({ name }) => name).sort()).toEqual([
    "order_changed",
    "orders",
    "orders_label",
    "retired",
    "summaries",
  ]);
  expect(compareSchemas(before.objects, after.objects)).toEqual([
    {
      type: "index",
      name: "orders_label",
      kind: "changed",
      before: "CREATE INDEX orders_label ON orders (label)",
      after: "CREATE INDEX orders_label ON orders (label DESC)",
    },
    {
      type: "table",
      name: "incoming",
      kind: "added",
      before: null,
      after: "CREATE TABLE incoming (id)",
    },
    {
      type: "table",
      name: "retired",
      kind: "removed",
      before: "CREATE TABLE retired (id)",
      after: null,
    },
    {
      type: "trigger",
      name: "order_changed",
      kind: "changed",
      before:
        "CREATE TRIGGER order_changed AFTER UPDATE ON orders BEGIN SELECT 1; END",
      after:
        "CREATE TRIGGER order_changed AFTER UPDATE ON orders BEGIN SELECT 2; END",
    },
    {
      type: "view",
      name: "summaries",
      kind: "changed",
      before: "CREATE VIEW summaries AS SELECT 'two  spaces' AS label",
      after: "CREATE VIEW summaries AS SELECT 'two spaces' AS label",
    },
  ]);
});

it("種類とSQLiteの名前照合で対応付け、行や内部テーブルの変化を除く", () => {
  const before = schema(`
    CREATE TABLE ORDERS (id UNIQUE);
    CREATE TABLE "État" (id);
    CREATE TABLE totals (id);
    CREATE TRIGGER totals AFTER UPDATE ON ORDERS BEGIN SELECT 1; END;
  `);
  const after = schema(`
    CREATE TABLE orders (id UNIQUE);
    INSERT INTO orders VALUES (42);
    ANALYZE;
    CREATE TABLE "état" (id);
    CREATE VIEW totals AS SELECT 1;
    CREATE TRIGGER totals AFTER UPDATE ON orders BEGIN SELECT 1; END;
  `);
  expect(before.kind).toBe("catalog");
  expect(after.kind).toBe("catalog");
  if (before.kind !== "catalog" || after.kind !== "catalog") return;
  expect(
    compareSchemas(before.objects, after.objects).map(
      ({ type, name, kind }) => [type, name, kind],
    ),
  ).toEqual([
    ["table", "orders", "changed"],
    ["table", "totals", "removed"],
    ["table", "État", "removed"],
    ["table", "état", "added"],
    ["trigger", "totals", "changed"],
    ["view", "totals", "added"],
  ]);

  const sameDefinition = schema(
    "CREATE TABLE ORDERS (id UNIQUE); INSERT INTO ORDERS VALUES (12); ANALYZE;",
  );
  const emptyTable = schema("CREATE TABLE ORDERS (id UNIQUE)");
  expect(sameDefinition).toEqual(emptyTable);
});

it("上限いっぱいの定義は末尾まで読み、オブジェクト数・名前・単一DDL・合計の上限超過を返す", () => {
  const oneDefinition = (length: number) =>
    "CREATE VIEW sample AS SELECT '" +
    "a".repeat(length - "CREATE VIEW sample AS SELECT ''".length) +
    "'";
  const maximum = oneDefinition(65536);
  expect(schema(maximum)).toEqual({
    kind: "catalog",
    objects: [{ type: "view", name: "sample", definition: maximum }],
  });
  expect(schema(oneDefinition(65537))).toEqual({ kind: "limit" });
  expect(schema(`CREATE TABLE "${"表".repeat(683)}" (id)`)).toEqual({
    kind: "limit",
  });
  expect(
    schema(
      Array.from(
        { length: 257 },
        (_, i) => `CREATE TABLE sample${i} (id);`,
      ).join(""),
    ),
  ).toEqual({ kind: "limit" });
  expect(
    schema(
      Array.from(
        { length: 9 },
        (_, i) => `CREATE VIEW sample${i} AS SELECT '${"a".repeat(60_000)}';`,
      ).join(""),
    ),
  ).toEqual({ kind: "limit" });
});

it("SQLiteが内部用と分類したテーブルを残して種別を付ける", () => {
  const result = schema(`
    CREATE TABLE article_search_content (title);
    CREATE VIRTUAL TABLE article_search USING fts4(title, content=article_search_content);
    CREATE TABLE article_search_notes (id);
    CREATE INDEX article_notes_index ON article_search_notes (id);
  `);
  expect(result.kind).toBe("catalog");
  if (result.kind !== "catalog") return;
  expect(
    result.objects.map(({ name, shadow }) => [name, shadow ?? false]),
  ).toEqual([
    ["article_search_content", true],
    ["article_search", false],
    ["article_search_segments", true],
    ["article_search_segdir", true],
    ["article_search_docsize", true],
    ["article_search_stat", true],
    ["article_search_notes", false],
    ["article_notes_index", false],
  ]);
  expect(
    compareSchemas([], result.objects).find(
      ({ name }) => name === "article_search_content",
    ),
  ).toEqual({
    type: "table",
    name: "article_search_content",
    shadow: true,
    kind: "added",
    before: null,
    after: "CREATE TABLE article_search_content (title)",
  });
});
