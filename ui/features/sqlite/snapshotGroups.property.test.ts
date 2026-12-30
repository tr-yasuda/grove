import { fc, test } from "@fast-check/vitest";
import init from "sql.js";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { SnapshotGroupSelection } from "./snapshotGroups.ts";

const sqlite = await init();
const samples = [
  "NULL",
  "'NULL'",
  "1",
  "1.0",
  "'1'",
  "x'31'",
  "x'32'",
  "'a'",
  "'A'",
  "CAST(x'610061' AS TEXT)",
  "CAST(x'610062' AS TEXT)",
  "CAST(x'80' AS TEXT)",
  "CAST(x'81' AS TEXT)",
  "9223372036854775806",
  "9223372036854775807",
  "printf('%0600d', 1)",
  "printf('%0600d', 2)",
  "''",
  "x''",
];

test.prop(
  [
    fc.array(fc.integer({ min: 0, max: samples.length - 1 }), {
      maxLength: 40,
    }),
    fc.boolean(),
  ],
  propertySettings(100),
)(
  "格納型または値が違う行は表示が同じでも混ぜず、全グループの件数と元の行を照合できる",
  (indices, withoutRowid) => {
    const database = new sqlite.Database();
    try {
      database.run(
        "CREATE TABLE samples (id INTEGER PRIMARY KEY, value_key COLLATE NOCASE)" +
          (withoutRowid ? " WITHOUT ROWID" : ""),
      );
      const expected = new Map<number, string[]>();
      indices.forEach((sample, index) => {
        const id = index + 1;
        database.run(
          "INSERT INTO samples VALUES (?, " + samples[sample] + ")",
          [id],
        );
        const ids = expected.get(sample) ?? [];
        ids.push(String(id));
        expected.set(sample, ids);
      });
      database.run("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
      const selection = new SnapshotGroupSelection(database, "samples");
      const page = selection.read({ kind: "group", column: 1, offset: 0 });
      if (page.kind !== "groups") throw Error("値ごとの件数がありません");
      expect(page.totalRows).toBe(indices.length);
      expect(page.nullRows).toBe(expected.get(0)?.length ?? 0);
      expect(page.groups).toHaveLength(expected.size);
      for (const group of page.groups) {
        const detail = selection.read({
          kind: "rows",
          column: 1,
          index: group.index,
          offset: 0,
        });
        if (detail.kind !== "rows") throw Error("該当行がありません");
        const ids = detail.table.rows.map((row) => row[1]);
        expect(ids).toHaveLength(group.matchedRows);
        const sample = indices[Number(ids[0]) - 1];
        expect(ids).toEqual(expected.get(sample));
        expected.delete(sample);
      }
      expect(expected.size).toBe(0);
    } finally {
      database.close();
    }
  },
);
