import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import init from "sql.js";
import { displayNames, readTables, readTable } from "./snapshotData.ts";
import type { SnapshotFilter } from "./snapshotFilter.ts";

it("通常テーブルを一覧にし、引用符付きの名前とSQLiteの値を読み取る", async () => {
  const fixture = new DatabaseSync(":memory:");
  fixture.exec(`
    CREATE TABLE "明細""履歴" (
      "識別""子" INTEGER, label TEXT, missing TEXT, source BLOB
    );
    INSERT INTO "明細""履歴"
      VALUES (9223372036854775807, '注文', NULL, zeroblob(1048576));
    INSERT INTO "明細""履歴"
      VALUES (-9223372036854775808, 'NULL', '', x'01');
    CREATE VIEW report AS SELECT * FROM "明細""履歴";
    CREATE VIRTUAL TABLE summary USING fts3(value);
  `);
  const root = await mkdtemp(join(tmpdir(), "grove-sqlite-data-"));
  try {
    const file = join(root, "data.sqlite");
    await backup(fixture, file);
    const sql = await init();
    const database = new sql.Database(await readFile(file));
    try {
      const catalog = readTables(database);
      expect(catalog.names).toEqual(['明細"履歴']);
      const table = readTable(database, catalog.names[0]);
      expect(table.definition).toContain('CREATE TABLE "明細""履歴"');
      expect(table.columns).toEqual(['識別"子', "label", "missing", "source"]);
      expect(table.rows).toEqual([
        ["9223372036854775807", "注文", null, { bytes: 1048576 }],
        ["-9223372036854775808", "NULL", "", { bytes: 1 }],
      ]);
    } finally {
      database.close();
    }
  } finally {
    fixture.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("テーブル・行・列の上限を伝え、UTF-16の途中で文字を壊さず省略する", async () => {
  const sql = await init();
  const database = new sql.Database();
  try {
    const extraColumns = Array.from(
      { length: 24 },
      (_, index) => `member_${index} TEXT`,
    );
    database.run(`
      PRAGMA encoding = 'UTF-16le';
      CREATE TABLE orders (
        address TEXT, generated AS (upper(address)), ${extraColumns.join(", ")}
      );
    `);
    database.run(
      `
      WITH RECURSIVE numbers(row) AS (
        VALUES(1) UNION ALL SELECT row + 1 FROM numbers WHERE row < 101
      )
      INSERT INTO orders (address) SELECT ? FROM numbers;
    `,
      ["a".repeat(255) + "🚀"],
    );
    for (let index = 0; index < 129; index++) {
      database.run(`CREATE TABLE catalog_${index} (value)`);
    }

    const catalog = readTables(database);
    expect(catalog.names).toHaveLength(128);
    expect(catalog.moreTables).toBe(true);

    const table = readTable(database, "orders");
    expect(table.columns).toHaveLength(24);
    expect(table.columns).not.toContain("generated");
    expect(table.omittedColumns).toBe(true);
    expect(table.rows).toHaveLength(100);
    expect(table.moreRows).toBe(true);
    expect(table.rows[0][0]).toBe("a".repeat(255) + "…");
  } finally {
    database.close();
  }
});

it("長いテーブル名と列名が切り詰め後に同じでも区別できる", () => {
  const prefix = "a".repeat(172);
  const suffix = "z".repeat(60);
  const labels = displayNames([
    prefix + "1" + suffix,
    prefix + "2" + suffix,
    prefix + "3" + suffix,
    prefix + "4" + suffix + "れ",
  ]);
  expect(new Set(labels).size).toBe(4);
  expect(labels.every((label) => label.length <= 160)).toBe(true);
  expect(labels[3]).toMatch(/れ$/);
});

it("画面で同じに見える空白違いの名前を区別する", () => {
  const labels = displayNames(["A B", "A  B", " A B ", "#2 A B", "A\tB"]);
  const visibleLabels = labels.map((label) =>
    label.replace(/\s+/gu, " ").trim(),
  );
  expect(new Set(visibleLabels).size).toBe(labels.length);
  expect(labels[0]).toBe("A B");
  expect(labels[3]).toBe("#2 A B");
});

it("空の識別子と引用符・空白を含む識別子を表示で区別する", () => {
  expect(displayNames(["", '""', " ", '" "'])).toEqual([
    '""',
    '#2 ""',
    '" "',
    '#4 " "',
  ]);
});

it("列値の照合で格納型と隣り合う64ビット整数を区別する", async () => {
  const sqlite = await init();
  const database = new sqlite.Database();
  try {
    database.run(`
      CREATE TABLE samples (id INTEGER PRIMARY KEY, value COLLATE NOCASE);
      INSERT INTO samples VALUES
        (1, 9223372036854775807), (2, 9223372036854775806),
        (3, '9223372036854775807'), (4, -9223372036854775808),
        (5, NULL), (6, 'NULL'), (7, 3.0), (8, 3), (9, '3'), (10, ''),
        (11, 'null'), (12, x'4e554c4c'), (13, 1e999);
    `);
    const rowsFor = (filter: SnapshotFilter) =>
      readTable(database, "samples", filter).rows.map(([id]) => id);

    expect(
      rowsFor({ column: 1, type: "integer", value: "9223372036854775807" }),
    ).toEqual(["1"]);
    expect(
      rowsFor({ column: 1, type: "integer", value: "-9223372036854775808" }),
    ).toEqual(["4"]);
    expect(
      rowsFor({ column: 1, type: "text", value: "9223372036854775807" }),
    ).toEqual(["3"]);
    expect(rowsFor({ column: 1, type: "null" })).toEqual(["5"]);
    expect(rowsFor({ column: 1, type: "text", value: "NULL" })).toEqual(["6"]);
    expect(rowsFor({ column: 1, type: "real", value: "3" })).toEqual(["7"]);
    expect(rowsFor({ column: 1, type: "integer", value: "3" })).toEqual(["8"]);
    expect(rowsFor({ column: 1, type: "text", value: "3" })).toEqual(["9"]);
    expect(rowsFor({ column: 1, type: "text", value: "" })).toEqual(["10"]);
    expect(rowsFor({ column: 1, type: "real", value: "Infinity" })).toEqual([
      "13",
    ]);
    expect(() =>
      rowsFor({ column: 1, type: "integer", value: "9223372036854775808" }),
    ).toThrow(errorWithMessage("Unsupported SQLite filter"));
    expect(() => rowsFor({ column: 1, type: "text", value: "\uD800" })).toThrow(
      errorWithMessage("Unsupported SQLite filter"),
    );
    expect(() => rowsFor({ column: 2, type: "text", value: "NULL" })).toThrow(
      errorWithMessage("Unsupported SQLite filter"),
    );
  } finally {
    database.close();
  }
});

it("不正な符号化の文字列を正規の置換文字と区別し、後者だけを照合する", async () => {
  const sqlite = await init();
  for (const [encoding, malformed] of [
    ["UTF-8", "FF"],
    ["UTF-16le", "00D8"],
    ["UTF-16be", "D800"],
  ]) {
    const database = new sqlite.Database();
    try {
      database.run(`
        PRAGMA encoding = '${encoding}';
        CREATE TABLE samples (id INTEGER PRIMARY KEY, value TEXT);
        INSERT INTO samples VALUES (1, CAST(x'${malformed}' AS TEXT)), (2, char(65533));
      `);
      expect(readTable(database, "samples").rows).toEqual([
        ["1", { kind: "invalidText" }],
        ["2", "�"],
      ]);
      expect(
        readTable(database, "samples", { column: 1, type: "text", value: "�" })
          .rows,
      ).toEqual([["2", "�"]]);
    } finally {
      database.close();
    }
  }
});

it("降順の主キーに従って行を並べ、長い定義を切り詰めても値を表示する", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  database.run(`
    CREATE TABLE samples (
      first INTEGER, second INTEGER, description TEXT DEFAULT '${"長".repeat(17_000)}',
      PRIMARY KEY (first DESC, second)
    ) WITHOUT ROWID;
    INSERT INTO samples VALUES (1, 2, ''), (2, 2, '後'), (2, 1, '先');
  `);
  const table = readTable(database, "samples");
  expect(table.rows).toEqual([
    ["2", "1", "先"],
    ["2", "2", "後"],
    ["1", "2", ""],
  ]);
  expect(table.definition).toMatch(/^CREATE TABLE samples \(/);
  expect(table.definition).toMatch(/…$/);
  expect(table.definition).not.toContain("WITHOUT ROWID");
});

it.each([
  { column: 0, type: "integer", value: "1.0" },
  { column: 0, type: "integer", value: "0x1" },
  { column: 0, type: "integer", value: "-9223372036854775809" },
  { column: 0, type: "real", value: "1e999" },
  { column: 0, type: "real", value: "NaN" },
  { column: 0.5, type: "null" },
] satisfies SnapshotFilter[])(
  "不正な絞り込み %j で別の値を選ばない",
  async (filter) => {
    const sqlite = await init();
    const database = new sqlite.Database();
    try {
      database.run(
        "CREATE TABLE samples (value); INSERT INTO samples VALUES (1), (1.0), (1e999), (NULL)",
      );
      expect(() => readTable(database, "samples", filter)).toThrow(
        errorWithMessage("Unsupported SQLite filter"),
      );
    } finally {
      database.close();
    }
  },
);
it("静止コピーで適用した条件と同じ実行計画を返し、解除後は索引検索を残さない", async () => {
  const sql = await init();
  const db = new sql.Database();
  try {
    db.run(`CREATE TABLE events (notes TEXT);
      CREATE INDEX "missing notes" ON events(notes);
      INSERT INTO events VALUES ('done'), (NULL);`);
    const filtered = readTable(db, "events", { column: 0, type: "null" });
    expect(filtered.rows).toEqual([[null]]);
    expect(filtered.plan).toEqual([
      {
        id: expect.any(Number),
        parent: 0,
        detail: expect.stringMatching(/SEARCH .*missing notes/),
      },
    ]);
    expect(readTable(db, "events").plan?.map((step) => step.detail)).toEqual([
      "SCAN snapshot_row",
    ]);
  } finally {
    db.close();
  }
});

it("索引名だけで計画の表示上限を超えても、絞り込んだ行を読める", async () => {
  const sql = await init();
  const db = new sql.Database();
  try {
    db.run(`CREATE TABLE events (notes TEXT);
      CREATE INDEX "${"x".repeat(17000)}" ON events(notes);
      INSERT INTO events VALUES ('done'), (NULL);`);
    const filtered = readTable(db, "events", { column: 0, type: "null" });
    expect(filtered.rows).toEqual([[null]]);
    expect(filtered.plan).toBeNull();
  } finally {
    db.close();
  }
});
