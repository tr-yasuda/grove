import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import init from "sql.js";
import { displayNames, readTables, readTable } from "./snapshotData.ts";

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
