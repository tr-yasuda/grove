import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { chartData } from "./chartData.ts";

const integer = fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 1n });
const finite = fc.oneof(
  integer,
  fc.double({ noNaN: true, noDefaultInfinity: true }),
);

test.prop(
  [fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 3n })],
  propertySettings(100),
)("64ビット整数の隣り合う3点は入力順にかかわらず両端と中央に並ぶ", (value) => {
  const rows = [
    [value + 1n, value],
    [value + 2n, value + 1n],
    [value, value + 2n],
  ];
  const points = chartData(rows, "scatter", 0, 1)?.points;
  expect(points?.map(({ left, bottom }) => [left, bottom])).toEqual([
    [0.5, 0],
    [1, 0.5],
    [0, 1],
  ]);
});

test.prop(
  [
    fc.array(
      fc.oneof(finite, fc.constantFrom(null, "1", Infinity, -Infinity)),
      { minLength: 1, maxLength: 80 },
    ),
  ],
  propertySettings(100),
)("折れ線は欠損を越えず、有効な隣同士の結果行だけをつなぐ", (values) => {
  const data = chartData(
    values.map((value) => [value]),
    "line",
    undefined,
    0,
  );
  const indices = values.flatMap((value, index) =>
    typeof value === "bigint" || Number.isFinite(value) ? [index] : [],
  );
  expect(data?.points.map((point) => point.rowIndex) ?? []).toEqual(indices);
  const edges =
    data?.lines.flatMap((line) =>
      line
        .slice(1)
        .map((point, index) => [line[index].rowIndex, point.rowIndex]),
    ) ?? [];
  expect(edges).toEqual(
    indices
      .filter((index) => indices.includes(index + 1))
      .map((index) => [index, index + 1]),
  );
});

test.prop(
  [fc.array(finite, { minLength: 1, maxLength: 50 })],
  propertySettings(100),
)(
  "負の値と大きな正の値が混じる棒でもゼロと全行が描画範囲に収まる",
  (values) => {
    const chart = chartData(
      values.map((value) => [value]),
      "bar",
      undefined,
      0,
    );
    if (!chart || chart.zero === undefined)
      throw Error("棒と基準線を表示できません");
    const coordinates = [
      chart.zero,
      ...chart.points.flatMap(({ left, bottom }) => [left, bottom]),
    ];
    expect(Math.min(...coordinates)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...coordinates)).toBeLessThanOrEqual(1);
    for (const { y, bottom } of chart.points) {
      if (y < 0) expect(bottom).toBeLessThanOrEqual(chart.zero);
      else if (y > 0) expect(bottom).toBeGreaterThanOrEqual(chart.zero);
      else expect(bottom).toBe(chart.zero);
    }
  },
);
