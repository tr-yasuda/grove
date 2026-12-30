// 任意長のセルから巨大な整数を作らず、集計結果を表内で読み取れる桁数に制限する。
export const decimalSummaryMaxDigits = 100;
const extraAveragePlaces = 6;

function decimalText(units: bigint, places: number) {
  if (!places) return String(units);
  const digits = (units < 0n ? -units : units)
    .toString()
    .padStart(places + 1, "0");
  const fraction = digits.slice(-places).replace(/0+$/u, "");
  return (
    (units < 0n ? "-" : "") +
    digits.slice(0, -places) +
    (fraction ? "." + fraction : "")
  );
}

function averageText(sum: bigint, count: bigint, places: number) {
  const scaled = (sum < 0n ? -sum : sum) * 10n ** BigInt(extraAveragePlaces);
  const rounded = (scaled + count / 2n) / count;
  const text = decimalText(
    sum < 0n ? -rounded : rounded,
    places + extraAveragePlaces,
  );
  return scaled % count ? "≈" + text : text;
}

export function decimalSummary(values: readonly string[]) {
  const emptyRows: number[] = [];
  const excludedRows: number[] = [];
  const numbers: { row: number; coefficient: bigint; places: number }[] = [];
  let places = 0;
  values.forEach((value, row) => {
    if (!value) {
      emptyRows.push(row);
      return;
    }
    const match = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/u.exec(value);
    if (
      !match ||
      match[2].length + (match[3]?.length ?? 0) > decimalSummaryMaxDigits
    ) {
      excludedRows.push(row);
      return;
    }
    const fraction = (match[3] ?? "").replace(/0+$/u, "");
    places = Math.max(places, fraction.length);
    numbers.push({
      row,
      coefficient: BigInt(match[1] + match[2] + fraction),
      places: fraction.length,
    });
  });

  const units = numbers.map(
    (number) => number.coefficient * 10n ** BigInt(places - number.places),
  );
  let minimum = units[0];
  let maximum = units[0];
  let sum = 0n;
  for (const value of units) {
    sum += value;
    if (value < minimum) minimum = value;
    if (value > maximum) maximum = value;
  }
  return {
    sum: numbers.length ? decimalText(sum, places) : "—",
    average: numbers.length
      ? averageText(sum, BigInt(numbers.length), places)
      : "—",
    minimum: numbers.length ? decimalText(minimum, places) : "—",
    maximum: numbers.length ? decimalText(maximum, places) : "—",
    numericRows: numbers.map((number) => number.row),
    emptyRows,
    excludedRows,
    minimumRows: numbers.flatMap(({ row }, index) =>
      units[index] === minimum ? [row] : [],
    ),
    maximumRows: numbers.flatMap(({ row }, index) =>
      units[index] === maximum ? [row] : [],
    ),
  };
}
