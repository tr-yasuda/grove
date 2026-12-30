import { expect, test } from "vitest";
import { decimalSummary } from "./decimalSummary.ts";

test("合計と同率の極値は桁数や表記が違っても元の行をすべて保つ", () => {
  expect(
    decimalSummary(["001", "1.0", "0.1", "0.2", "-0", "+0", "", " 1"]),
  ).toEqual({
    sum: "2.3",
    average: "≈0.3833333",
    minimum: "0",
    maximum: "1",
    numericRows: [0, 1, 2, 3, 4, 5],
    emptyRows: [6],
    excludedRows: [7],
    minimumRows: [4, 5],
    maximumRows: [0, 1],
  });
});

test("空欄と数値以外を分け、数値がなければ合計も表示しない", () => {
  expect(
    decimalSummary([
      "",
      " ",
      "1 ",
      "0x10",
      "1e3",
      "1,000",
      "２",
      "1\n",
      "0".repeat(101),
      "1.",
      ".2",
      "−1",
      "-",
    ]),
  ).toEqual({
    sum: "—",
    average: "—",
    minimum: "—",
    maximum: "—",
    numericRows: [],
    emptyRows: [0],
    excludedRows: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    minimumRows: [],
    maximumRows: [],
  });
  expect(decimalSummary([]).sum).toBe("—");
});

test("隣り合う16桁の整数を区別し、合計と平均に浮動小数の誤差を含めない", () => {
  expect(
    decimalSummary(["9007199254740993", "9007199254740992"]),
  ).toMatchObject({
    sum: "18014398509481985",
    average: "9007199254740992.5",
    minimumRows: [1],
    maximumRows: [0],
  });
  expect(decimalSummary(["0.1", "0.2"])).toMatchObject({
    sum: "0.3",
    average: "0.15",
  });
  expect(decimalSummary(["0", "-1", "-1"])).toMatchObject({
    sum: "-2",
    average: "≈-0.666667",
    minimumRows: [1, 2],
    maximumRows: [0],
  });
});

test("符号と小数点を除く100桁まで受け付け、微小な負数も丸めてゼロにしない", () => {
  const tiny = "-0." + "0".repeat(98) + "1";
  expect(
    decimalSummary([tiny, tiny + "0", "+0", "9".repeat(101)]),
  ).toMatchObject({
    sum: tiny,
    average: "-0." + "0".repeat(99) + "5",
    minimum: tiny,
    maximum: "0",
    excludedRows: [1, 3],
  });
  expect(decimalSummary(["9".repeat(100), "1"]).sum).toBe(
    "1" + "0".repeat(100),
  );
});
