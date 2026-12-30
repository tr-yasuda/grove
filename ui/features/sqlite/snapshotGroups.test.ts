import init from "sql.js";
import { expect, test } from "vitest";
import { SnapshotGroupSelection } from "./snapshotGroups.ts";

const sqlite = await init();

test("値が101種類ある列の最後のページから一致行を開き、前のページや範囲外を拒否する", () => {
  const database = new sqlite.Database();
  try {
    database.run(`
      CREATE TABLE sample(value);
      WITH RECURSIVE numbers(n) AS (
        VALUES(101) UNION ALL SELECT n - 1 FROM numbers WHERE n > 1
      )
      INSERT INTO sample SELECT n FROM numbers;
    `);
    const selection = new SnapshotGroupSelection(database, "sample");
    const first = { kind: "group", column: 0, offset: 0 } as const;
    expect(selection.read(first)).toMatchObject({ totalRows: 101, more: true });
    expect(selection.read({ ...first, offset: 100 })).toMatchObject({
      more: false,
      totalRows: 101,
      groups: [{ index: 100, type: "integer", value: "101", matchedRows: 1 }],
    });
    const last = { kind: "rows", column: 0, index: 100, offset: 0 } as const;
    expect(selection.read(last)).toMatchObject({
      table: { rows: [["101"]], moreRows: false },
    });
    expect(() => selection.read({ ...last, index: 0 })).toThrow(/displayed/);
    expect(() => selection.read({ ...last, offset: 100 })).toThrow(/row range/);
    expect(() => selection.read({ ...last, kind: "valueBytes" })).toThrow(
      /byte range/,
    );
    expect(() => selection.read({ ...first, offset: 1 })).toThrow(/selection/);
    expect(() => selection.read({ ...first, column: 1 })).toThrow(/selection/);
    expect(selection.read(first)).toMatchObject({ more: true });
    expect(() => selection.read(last)).toThrow(/displayed/);
  } finally {
    database.close();
  }
});

test("同じ表示で同数の値でも格納型と選んだ値に対応する行だけを開く", () => {
  const database = new sqlite.Database();
  try {
    database.run(`
      CREATE TABLE measures(name, amount);
      INSERT INTO measures VALUES
        ('whole', 1), ('fraction', 1.0), ('label', '1'), ('binary', x'31'),
        ('absent', NULL), ('big', 9223372036854775807), ('larger', 1e999);
    `);
    const selection = new SnapshotGroupSelection(database, "measures");
    const page = selection.read({ kind: "group", column: 1, offset: 0 });
    if (page.kind !== "groups") throw Error("値ごとの件数がありません");
    const actual = page.groups.map(({ type, value, index }) => {
      const detail = selection.read({
        kind: "rows",
        column: 1,
        index,
        offset: 0,
      });
      if (detail.kind !== "rows") throw Error("該当行がありません");
      return [type, value, detail.table.rows.map((row) => row[1])];
    });
    expect(actual).toHaveLength(7);
    expect(actual).toEqual(
      expect.arrayContaining([
        ["integer", "1", ["whole"]],
        ["real", "1", ["fraction"]],
        ["text", "1", ["label"]],
        ["blob", { bytes: 1 }, ["binary"]],
        ["null", null, ["absent"]],
        ["integer", "9223372036854775807", ["big"]],
        ["real", "Infinity", ["larger"]],
      ]),
    );
  } finally {
    database.close();
  }
});
