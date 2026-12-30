import { expect, it } from "vitest";
import { delimitedValueSummary } from "./delimitedValueSummary.ts";

it("値を変換せずに最初の出現順でまとめ、該当する行をすべて保持する", () => {
  const values = [
    "",
    "001",
    "1",
    " ",
    "001",
    "__proto__",
    "",
    "é",
    "e\u0301",
    " ",
  ];
  expect(Array.from(delimitedValueSummary(values))).toEqual([
    ["", [0, 6]],
    ["001", [1, 4]],
    ["1", [2]],
    [" ", [3, 9]],
    ["__proto__", [5]],
    ["é", [7]],
    ["e\u0301", [8]],
  ]);
});
