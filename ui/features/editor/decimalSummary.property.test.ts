import { fc, test } from "@fast-check/vitest";
import { expect } from "vitest";
import { propertySettings } from "../../../test/properties/settings.ts";
import { decimalSummary } from "./decimalSummary.ts";

test.prop(
  [
    fc.array(fc.integer({ min: -1_000_000, max: 1_000_000 }), {
      minLength: 1,
      maxLength: 100,
    }),
  ],
  propertySettings(100),
)(
  "金額の表示桁が異なる列の合計、極値と該当行はセント単位での集計に一致する",
  (cents) => {
    const amounts = cents.map((value, i) => (value / 100).toFixed(2 + (i % 3)));
    const result = decimalSummary(amounts);
    const min = Math.min(...cents);
    const max = Math.max(...cents);
    expect(result.sum).toBe(
      String(cents.reduce((sum, value) => sum + value, 0) / 100),
    );
    expect(result.minimum).toBe(String(min / 100));
    expect(result.maximum).toBe(String(max / 100));
    expect(result.minimumRows).toEqual(
      cents.flatMap((value, row) => (value === min ? [row] : [])),
    );
    expect(result.maximumRows).toEqual(
      cents.flatMap((value, row) => (value === max ? [row] : [])),
    );
  },
);

test.prop(
  [fc.bigInt({ min: -(10n ** 98n), max: 10n ** 98n })],
  propertySettings(100),
)("大きな整数を挟む3件の平均は隣接する整数を丸めず中央の値になる", (middle) => {
  const result = decimalSummary([
    String(middle + 1n),
    String(middle),
    String(middle - 1n),
  ]);
  expect(result.average).toBe(String(middle));
  expect(result.sum).toBe(String(middle * 3n));
  expect(result.minimumRows).toEqual([2]);
  expect(result.maximumRows).toEqual([0]);
});
