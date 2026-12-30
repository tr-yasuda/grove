import { expect, it } from "vitest";
import { chartData, numericColumns } from "./chartData.ts";

it("棒を0から正負に伸ばし、行順の軸に欠損分の間隔を残す", () => {
  const chart = chartData([[-4], [null], [12]], "bar", undefined, 0);
  expect(chart).toMatchObject({
    zero: 0.25,
    xRange: { min: 1, max: 3 },
    yRange: { min: -4, max: 12 },
    points: [
      { rowIndex: 0, left: 0, bottom: 0 },
      { rowIndex: 2, left: 1, bottom: 1 },
    ],
  });
});

it("折れ線はXが前の値より小さくても元の行順で結び、欠損の前後を結ばない", () => {
  const chart = chartData(
    [
      [4, 1],
      [2, 2],
      [null, 3],
      [3, 6],
      [1, 7],
    ],
    "line",
    0,
    1,
  );
  expect(
    chart?.lines.map((segment) => segment.map((point) => point.rowIndex)),
  ).toEqual([
    [0, 1],
    [3, 4],
  ]);
});

it("隣り合う大きな整数と符号の異なる大きな実数を見分ける", () => {
  const chart = chartData(
    [
      [9007199254740992n, -1e308],
      [9007199254740993n, 0.5],
      [9007199254740994n, 1e308],
    ],
    "scatter",
    0,
    1,
  );
  expect(chart?.points.map(({ left, bottom }) => [left, bottom])).toEqual([
    [0, 0],
    [0.5, 0.5],
    [1, 1],
  ]);
  expect(chart?.lines).toEqual([]);
});

it("数値に見える文字列や非有限値を候補に入れず、数値列が途中の行でも見つかる", () => {
  const rows = [
    ["12", null, { kind: "blob" }, -Infinity, Infinity, NaN, null, 12],
    [
      { kind: "truncated", text: "12" },
      null,
      null,
      null,
      null,
      null,
      13n,
      null,
    ],
  ];
  expect(numericColumns(rows)).toEqual([6, 7]);
  expect(chartData(rows, "scatter", 6, 7)).toBeUndefined();
});

it("軸の値がすべて同じなら中央に置き、欠損の両側で孤立した点には線を引かない", () => {
  const chart = chartData(
    [
      [5, 0],
      [null, 0],
      [5, 0],
    ],
    "line",
    0,
    1,
  );
  expect(chart?.points).toMatchObject([
    { rowIndex: 0, left: 0.5, bottom: 0.5 },
    { rowIndex: 2, left: 0.5, bottom: 0.5 },
  ]);
  expect(chart?.lines).toEqual([]);
});
