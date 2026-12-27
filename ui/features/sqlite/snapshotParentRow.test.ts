import init from "sql.js";
import { expect, it } from "vitest";
import { readParentRow } from "./snapshotParentRow.ts";
import { readTable, readTables } from "./snapshotData.ts";

it("絞り込み後の子行から複合主キーを SQL 内の値で照合する", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  database.exec(`
    CREATE TABLE "在庫""台帳" (
      region TEXT COLLATE NOCASE, token BLOB, serial INTEGER, label TEXT,
      PRIMARY KEY (serial, region, token)
    ) WITHOUT ROWID;
    CREATE TABLE requests (
      rowid TEXT, oid TEXT, _rowid_ TEXT, topic,
      reference INTEGER, client_region TEXT COLLATE RTRIM, payload BLOB,
      FOREIGN KEY (reference, client_region, payload) REFERENCES "在庫""台帳"
    );
    CREATE INDEX requests_index ON requests(topic, reference DESC);
    INSERT INTO "在庫""台帳" VALUES
      ('East', x'01', 9223372036854775807, '精密な一致'),
      ('East', x'02', 9223372036854775807, 'BLOB が異なる'),
      ('East', x'01', 9223372036854775806, '整数が異なる');
    INSERT INTO requests VALUES
      ('a', 'x', 'value', '処理済み', 9223372036854775807, 'east', x'02'),
      ('b', 'x', 'value', NULL, 9223372036854775806, 'east', x'01'),
      ('c', 'x', 'value', NULL, 9223372036854775807, 'eAST', x'01');
    PRAGMA trusted_schema = OFF;
    PRAGMA query_only = ON;
  `);
  expect(database.exec("PRAGMA foreign_key_check(requests)")).toEqual([]);
  const tableIndex = readTables(database).names.indexOf("requests");
  const found = readParentRow(database, {
    tableIndex,
    keyIndex: 0,
    filter: { column: 3, type: "null" },
    rowIndex: 1,
  });

  expect(found).toMatchObject({
    kind: "found",
    table: {
      rows: [["East", { bytes: 1 }, "9223372036854775807", "精密な一致"]],
      moreRows: false,
    },
  });
});

it("子の NULL、孤児、複数一致、不正な定義では親行を返さない", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  database.exec(`
    CREATE TABLE good_parent (code TEXT, region INTEGER, PRIMARY KEY (code, region));
    CREATE TABLE good_child (code TEXT, region INTEGER, FOREIGN KEY (code, region) REFERENCES good_parent);
    INSERT INTO good_parent VALUES ('known', 2);
    INSERT INTO good_child VALUES ('known', NULL), ('absent', 2);
    CREATE TABLE missing_child (code REFERENCES missing_parent(code));
    INSERT INTO missing_child VALUES (3);

    CREATE TABLE duplicate_parent (code TEXT);
    CREATE TABLE duplicate_child (code INTEGER REFERENCES duplicate_parent(code));
    INSERT INTO duplicate_parent VALUES ('3'), ('3');
    INSERT INTO duplicate_child VALUES (3);

    CREATE TABLE wrong_collation (code TEXT COLLATE NOCASE);
    CREATE UNIQUE INDEX wrong_key ON wrong_collation(code COLLATE BINARY);
    CREATE TABLE invalid_child (code REFERENCES wrong_collation(code));
    INSERT INTO wrong_collation VALUES ('a');
    INSERT INTO invalid_child VALUES ('A');
    PRAGMA trusted_schema = OFF;
    PRAGMA query_only = ON;
  `);

  const { names } = readTables(database);
  const cases = [
    ["good_child", 0, "nullKey"],
    ["good_child", 1, "orphaned"],
    ["duplicate_child", 0, "ambiguous"],
    ["invalid_child", 0, "invalidKey"],
    ["missing_child", 0, "missingTable"],
  ] as const;
  const results = cases.map(([child, rowIndex]) =>
    readParentRow(database, {
      tableIndex: names.indexOf(child),
      rowIndex,
      keyIndex: 0,
    }),
  );

  expect(results).toEqual(cases.map(([, , kind]) => ({ kind })));
});

it("主キー索引の照合順序を、暗黙の参照先と子行の表示順に適用する", async ({
  onTestFinished,
}) => {
  const sqlite = await init();
  const database = new sqlite.Database();
  onTestFinished(() => database.close());
  database.exec(`
    CREATE TABLE case_sensitive (code TEXT COLLATE NOCASE, PRIMARY KEY (code COLLATE BINARY));
    CREATE TABLE strict_child (code REFERENCES case_sensitive);
    INSERT INTO case_sensitive VALUES ('a');
    INSERT INTO strict_child VALUES ('A');

    CREATE TABLE case_insensitive (code TEXT COLLATE BINARY, PRIMARY KEY (code COLLATE NOCASE)) WITHOUT ROWID;
    CREATE TABLE loose_child (code REFERENCES case_insensitive);
    INSERT INTO case_insensitive VALUES ('a');
    INSERT INTO loose_child VALUES ('A');

    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE ordered_child (
      code TEXT COLLATE NOCASE, ref INTEGER REFERENCES parent(id), details TEXT,
      PRIMARY KEY (code COLLATE BINARY)
    ) WITHOUT ROWID;
    INSERT INTO parent VALUES (1), (2);
    INSERT INTO ordered_child VALUES ('a', 1, 'z'), ('A', 2, 'a');
    CREATE INDEX child_by_ref ON ordered_child(code COLLATE NOCASE, ref DESC);
    CREATE INDEX child_by_details ON ordered_child(code COLLATE NOCASE, details DESC, ref);
    PRAGMA trusted_schema = OFF;
    PRAGMA query_only = ON;
  `);
  expect(
    database.exec("PRAGMA foreign_key_check(strict_child)")[0]?.values,
  ).toEqual([["strict_child", 1, "case_sensitive", 0]]);
  expect(database.exec("PRAGMA foreign_key_check(loose_child)")).toEqual([]);
  const { names } = readTables(database);
  const lookup = (child: string) =>
    readParentRow(database, {
      tableIndex: names.indexOf(child),
      rowIndex: 0,
      keyIndex: 0,
    });

  expect({
    strict: lookup("strict_child"),
    loose: lookup("loose_child"),
    child: readTable(database, "ordered_child").rows[0],
    parent: lookup("ordered_child"),
  }).toMatchObject({
    strict: { kind: "orphaned" },
    loose: { kind: "found", table: { rows: [["a"]] } },
    child: ["A", "2", "a"],
    parent: { kind: "found", table: { rows: [["2"]] } },
  });
});
