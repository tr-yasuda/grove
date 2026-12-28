import init from "sql.js/dist/sql-wasm-inline.js";
import { expect, it } from "vitest";
import { compareRows } from "./snapshotRowComparison.ts";

const sqlite = await init({ useOldExtensionFunctions: false });

function compare(beforeSql: string, afterSql: string) {
  const before = new sqlite.Database();
  const after = new sqlite.Database();
  try {
    before.run(beforeSql);
    after.run(afterSql);
    before.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
    after.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
    return compareRows(sqlite, before, after, "orders");
  } finally {
    before.close();
    after.close();
  }
}

it("複合主キーの照合順序で同じ行を探し、作り直した表は列名で照合する", () => {
  const result = compare(
    `CREATE TABLE orders (shop TEXT, id INTEGER, amount, PRIMARY KEY (shop COLLATE NOCASE, id DESC)) WITHOUT ROWID;
     INSERT INTO orders VALUES ('ACME', 9007199254740992, 11), ('ACME', 9007199254740993, 12);`,
    `CREATE TABLE orders (amount, id INTEGER, shop TEXT, notes, PRIMARY KEY (shop COLLATE NOCASE, id DESC)) WITHOUT ROWID;
     INSERT INTO orders VALUES (12, 9007199254740993, 'acme', NULL), (13, 9007199254740994, 'ACME', NULL);`,
  );
  expect(result).toMatchObject({
    kind: "compared",
    columns: ["shop", "id", "amount", "notes"],
    keyColumns: [0, 1],
    counts: { added: 1, changed: 1, removed: 1 },
    changes: [
      {
        kind: "changed",
        before: [
          { type: "text", value: "ACME" },
          { type: "integer", value: "9007199254740993" },
          { type: "integer", value: "12" },
          null,
        ],
        after: [
          { type: "text", value: "acme" },
          { type: "integer", value: "9007199254740993" },
          { type: "integer", value: "12" },
          { type: "null", value: null },
        ],
        changedColumns: [0, 3],
      },
      {
        kind: "removed",
        before: [
          expect.anything(),
          { type: "integer", value: "9007199254740992" },
          expect.anything(),
          null,
        ],
        after: null,
      },
      {
        kind: "added",
        before: null,
        after: [
          expect.anything(),
          { type: "integer", value: "9007199254740994" },
          expect.anything(),
          { type: "null", value: null },
        ],
      },
    ],
  });
});

it("101行目の長い文字列と同じ長さのBLOBと格納型の変更を区別する", () => {
  const schema = `CREATE TABLE orders (id INTEGER PRIMARY KEY, notes, fingerprint, amount);
    WITH RECURSIVE ids(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM ids WHERE id < 101)
    INSERT INTO orders SELECT id, printf('%0512d', 0) || 'a', X'1234', 1 FROM ids;`;
  const result = compare(
    schema,
    schema +
      `
    UPDATE orders SET notes = printf('%0512d', 0) || 'b', fingerprint = X'1357', amount = 1.0 WHERE id = 101;
  `,
  );
  expect(result).toMatchObject({
    kind: "compared",
    counts: { added: 0, changed: 1, removed: 0 },
    changes: [
      {
        kind: "changed",
        before: [
          { type: "integer", value: "101" },
          { type: "text", value: "0".repeat(512) + "…" },
          { type: "blob", value: { bytes: 2 } },
          { type: "integer", value: "1" },
        ],
        after: [
          { type: "integer", value: "101" },
          { type: "text", value: "0".repeat(512) + "…" },
          { type: "blob", value: { bytes: 2 } },
          { type: "real", value: "1" },
        ],
        changedColumns: [1, 2, 3],
      },
    ],
  });
});

it.each([
  ["列順", "PRIMARY KEY (id, shop)"],
  ["照合順序", "PRIMARY KEY (shop COLLATE BINARY, id)"],
  ["昇順と降順", "PRIMARY KEY (shop COLLATE NOCASE, id DESC)"],
])("主キーの%sが違う場合は未比較とする", (_label, afterKey) => {
  expect(
    compare(
      "CREATE TABLE orders (id INTEGER, shop TEXT, PRIMARY KEY (shop COLLATE NOCASE, id));",
      `CREATE TABLE orders (id INTEGER, shop TEXT, ${afterKey});`,
    ),
  ).toEqual({ kind: "keyMismatch" });
});

it("同じ複合主キーにNULLを含む行が複数ある場合は、取得上限より後でも未比較とする", () => {
  const schema =
    "CREATE TABLE orders (id INTEGER, shop TEXT, PRIMARY KEY (shop, id));";
  expect(
    compare(
      schema +
        `WITH RECURSIVE ids(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM ids WHERE id < 2001)
    INSERT INTO orders SELECT id, 'B' FROM ids;
    INSERT INTO orders VALUES (2001, NULL), (2001, NULL);`,
      schema,
    ),
  ).toEqual({ kind: "nullKey", side: "before" });
});

it("行数制限を超えた表は未比較とし、表示だけの上限とは区別する", () => {
  const schema = "CREATE TABLE orders (id INTEGER PRIMARY KEY, amount);";
  const populate = (count: number) => `${schema}
    WITH RECURSIVE ids(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM ids WHERE id < ${count})
    INSERT INTO orders SELECT id, 'a' FROM ids;`;
  expect(compare(schema, populate(2001))).toEqual({
    kind: "rowLimit",
    side: "after",
  });
  const result = compare(schema, populate(2000));
  expect(result).toMatchObject({
    kind: "compared",
    counts: { added: 2000, changed: 0, removed: 0 },
  });
  expect(result.kind === "compared" ? result.changes.length : undefined).toBe(
    100,
  );
});

it("異なる文字エンコーディングで作成したコピーの同じ値を照合できる", () => {
  const schema =
    "CREATE TABLE orders (id TEXT PRIMARY KEY COLLATE NOCASE, note); INSERT INTO orders VALUES ('東京', 'a' || char(0) || '雪');";
  expect(
    compare(schema, "PRAGMA encoding = 'UTF-16le'; " + schema),
  ).toMatchObject({
    kind: "compared",
    changes: [],
  });
});

it("比較元の表名と同じビューは行の比較対象にならない", () => {
  expect(
    compare(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY);",
      "CREATE VIEW orders AS SELECT 1 AS id;",
    ),
  ).toEqual({ kind: "unavailableTable", side: "after" });
});

it("同じバイト数のBLOB主キーを差分の一覧と詳細で区別できる値を返す", () => {
  const schema = "CREATE TABLE orders (id BLOB PRIMARY KEY, amount);";
  expect(
    compare(
      schema + "INSERT INTO orders VALUES (X'11', 1), (X'22', 2);",
      schema + "INSERT INTO orders VALUES (X'11', 3), (X'22', 4);",
    ),
  ).toMatchObject({
    kind: "compared",
    changes: [
      { kind: "changed", before: [{ keyPreview: "X'11'" }, { value: "1" }] },
      { kind: "changed", before: [{ keyPreview: "X'22'" }, { value: "2" }] },
    ],
  });
});

it("同じ主キーを持つ表をWITHOUT ROWIDで作り直しても行を対応付ける", () => {
  expect(
    compare(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, note TEXT); INSERT INTO orders VALUES (1, 'pending');",
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, note TEXT) WITHOUT ROWID; INSERT INTO orders VALUES (1, 'approved');",
    ),
  ).toMatchObject({
    kind: "compared",
    counts: { added: 0, changed: 1, removed: 0 },
  });
});

it("読めない独自の主キー照合順序を理由として返す", () => {
  const source = new sqlite.Database();
  try {
    source.run(`
      CREATE TABLE orders (id TEXT PRIMARY KEY COLLATE NOCASE);
      PRAGMA writable_schema = ON;
      UPDATE sqlite_schema SET sql = replace(sql, 'NOCASE', 'APP_CUSTOM') WHERE name = 'orders';
    `);
    const bytes = source.export();
    const before = new sqlite.Database(bytes);
    const after = new sqlite.Database(bytes);
    try {
      expect(compareRows(sqlite, before, after, "orders")).toEqual({
        kind: "unsupportedCollation",
        side: "before",
      });
    } finally {
      before.close();
      after.close();
    }
  } finally {
    source.close();
  }
});

it("列数が上限を超える複合主キーでは、NULL検査用のSQLを作る前に未比較を返す", () => {
  const columns = Array.from({ length: 1000 }, (_, index) => `key_${index}`);
  const schema = `CREATE TABLE orders (${columns.join(", ")}, PRIMARY KEY (${columns.join(", ")}));`;
  expect(compare(schema, schema)).toEqual({ kind: "columnLimit" });
});

it("符号化が異なるコピーも、元のバイト数が上限内なら比較する", () => {
  const schema = "CREATE TABLE orders (id INTEGER PRIMARY KEY, note TEXT);";
  expect(
    compare(
      "PRAGMA encoding = 'UTF-16le';" +
        schema +
        "INSERT INTO orders VALUES (1, replace(printf('%03000000d', 0), '0', '雪'));",
      schema + "INSERT INTO orders VALUES (1, '短');",
    ),
  ).toMatchObject({
    kind: "compared",
    counts: { added: 0, changed: 1, removed: 0 },
  });
});

it("主キーを持たない比較元と、仮想の生成列を持つ比較先は理由を区別する", () => {
  const normal = "CREATE TABLE orders (id INTEGER PRIMARY KEY, amount);";
  expect(compare("CREATE TABLE orders (id INTEGER, amount);", normal)).toEqual({
    kind: "missingKey",
    side: "before",
  });
  expect(
    compare(
      normal,
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, amount AS (id + 1) VIRTUAL);",
    ),
  ).toEqual({ kind: "unsupportedColumns", side: "after" });
  expect(
    compare(
      normal,
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, amount AS (id + 1) STORED);",
    ),
  ).toMatchObject({ kind: "compared", changes: [] });
});

it("どちらのコピーも上限内でも両方の列名を合わせて25列なら未比較になる", () => {
  const schema = (columns: string[]) =>
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, " + columns.join(", ") + ");";
  const oldColumns = Array.from({ length: 12 }, (_, index) => "prior_" + index);
  const newColumns = Array.from({ length: 12 }, (_, index) => "next_" + index);
  expect(
    compare(schema(oldColumns), schema(newColumns.slice(1))),
  ).toMatchObject({
    kind: "compared",
    columns: ["id", ...oldColumns, ...newColumns.slice(1)],
  });
  expect(compare(schema(oldColumns), schema(newColumns))).toEqual({
    kind: "columnLimit",
  });
});

it("同じ符号化なら不正な文字列の主キーをバイト単位で比較し、符号化が異なる場合は未比較にする", () => {
  const schema = "CREATE TABLE orders (id TEXT PRIMARY KEY, amount);";
  const damaged =
    schema + "INSERT INTO orders VALUES (CAST(X'FF' AS TEXT), 11);";
  expect(
    compare(damaged, damaged + "UPDATE orders SET amount = 12;"),
  ).toMatchObject({
    kind: "compared",
    counts: { added: 0, changed: 1, removed: 0 },
    changes: [
      {
        kind: "changed",
        before: [
          { type: "text", value: { kind: "invalidText" } },
          { type: "integer", value: "11" },
        ],
        after: [
          { type: "text", value: { kind: "invalidText" } },
          { type: "integer", value: "12" },
        ],
        changedColumns: [1],
      },
    ],
  });
  expect(compare(damaged, "PRAGMA encoding = 'UTF-16be'; " + schema)).toEqual({
    kind: "incompatibleEncoding",
  });
});

it("長い主キーでも先頭と末尾を表示し、表示上限で文字を壊さない", () => {
  const textStart = "a".repeat(23);
  const textEnd = "z".repeat(22);
  const text = textStart + "🚀" + "中間".repeat(20) + "🚀" + textEnd;
  const schema = "CREATE TABLE orders (id PRIMARY KEY, amount);";
  const source =
    schema +
    `INSERT INTO orders VALUES ('${text}', 3),
    (X'112233445566778800010299aabbccddeeff00', 4);`;
  const result = compare(
    source,
    source + "UPDATE orders SET amount = amount + 1;",
  );
  expect(result).toMatchObject({
    kind: "compared",
    counts: { added: 0, changed: 2, removed: 0 },
    changes: [
      {
        kind: "changed",
        before: [
          { keyPreview: JSON.stringify(textStart + "…" + textEnd) },
          { value: "3" },
        ],
      },
      {
        kind: "changed",
        before: [
          { keyPreview: "X'1122334455667788…99AABBCCDDEEFF00'" },
          { value: "4" },
        ],
      },
    ],
  });
});

it("比較を開始してから値の合計が上限を超えた場合は該当するコピーを伝える", () => {
  const schema = "CREATE TABLE orders (id INTEGER PRIMARY KEY, payload);";
  const larger =
    schema +
    "INSERT INTO orders VALUES (1, zeroblob(4194304)), (2, zeroblob(4194305));";
  expect(compare(larger, schema)).toEqual({
    kind: "valueLimit",
    side: "before",
  });
  expect(compare(schema, larger)).toEqual({
    kind: "valueLimit",
    side: "after",
  });
});
