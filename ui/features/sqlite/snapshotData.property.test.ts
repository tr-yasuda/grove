import { fc, test } from "@fast-check/vitest";
import init from "sql.js";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { readTable } from "./snapshotData.ts";

const sqlite = await init();

test.prop(
  [
    fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 2n }),
    fc.integer({ min: 0, max: 26 }),
  ],
  propertySettings(100),
)(
  "整数の絞り込みは64ビット境界まで、隣接する整数と同じ文字列や実数を区別する",
  (value, padding) => {
    const database = new sqlite.Database();
    try {
      database.run("CREATE TABLE samples (label TEXT, value)");
      database.run(
        "INSERT INTO samples VALUES ('target', CAST(? AS INTEGER)), ('neighbor', CAST(? AS INTEGER)), ('text', ?), ('real', CAST(? AS REAL))",
        [String(value), String(value + 1n), String(value), String(value)],
      );
      expect(
        readTable(database, "samples", {
          column: 1,
          type: "integer",
          value:
            " " +
            (value < 0n ? "-" : "+") +
            "0".repeat(padding) +
            String(value < 0n ? -value : value) +
            " ",
        }).rows,
      ).toEqual([["target", String(value)]]);
      expect(
        readTable(database, "samples", {
          column: 1,
          type: "text",
          value: String(value),
        }).rows,
      ).toEqual([["text", String(value)]]);
    } finally {
      database.close();
    }
  },
);
