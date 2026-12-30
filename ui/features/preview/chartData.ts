export type ChartKind = "bar" | "line" | "scatter";

type NumericValue = number | bigint;
type Point = {
  rowIndex: number;
  x: NumericValue;
  y: NumericValue;
  left: number;
  bottom: number;
};

function isNumeric(value: unknown): value is NumericValue {
  return (
    typeof value === "bigint" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

export function numericColumns(rows: readonly (readonly unknown[])[]) {
  const columns = new Set<number>();
  for (const row of rows)
    row.forEach((cell, index) => {
      if (isNumeric(cell)) columns.add(index);
    });
  return [...columns].sort((left, right) => left - right);
}

function scaleAxis(values: NumericValue[]) {
  let min = values[0];
  let max = values[0];
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }

  if (!(min < max)) return { min, max, portion: () => 0.5 };

  // Subtract before converting to a floating-point coordinate, so adjacent
  // SQLite INTEGER values stay distinct even above Number.MAX_SAFE_INTEGER.
  if (
    values.every(
      (value) => typeof value === "bigint" || Number.isInteger(value),
    )
  ) {
    const lower = BigInt(min);
    const span = BigInt(max) - lower;
    const precision = 2n ** 52n;
    return {
      min,
      max,
      portion: (value: NumericValue) =>
        Number(((BigInt(value) - lower) * precision) / span) /
        Number(precision),
    };
  }

  const lower = Number(min);
  const upper = Number(max);
  // Opposite-sign REAL values near Number.MAX_VALUE can overflow on subtraction.
  const divisor = Number.isFinite(upper - lower) ? 1 : 2;
  const span = upper / divisor - lower / divisor;
  return {
    min,
    max,
    portion: (value: NumericValue) =>
      (Number(value) / divisor - lower / divisor) / span,
  };
}

export function chartData(
  rows: readonly (readonly unknown[])[],
  kind: ChartKind,
  xColumn: number | undefined,
  yColumn: number,
) {
  const values = rows.flatMap((row, rowIndex) => {
    const x = xColumn === undefined ? rowIndex + 1 : row[xColumn];
    const y = row[yColumn];
    return isNumeric(x) && isNumeric(y) ? [{ rowIndex, x, y }] : [];
  });
  if (!values.length) return;

  const xAxis = scaleAxis(
    xColumn === undefined ? [1, rows.length] : values.map(({ x }) => x),
  );
  const yValues = values.map(({ y }) => y);
  if (kind === "bar") yValues.push(0);
  const yAxis = scaleAxis(yValues);
  const points: Point[] = values.map((point) => ({
    ...point,
    left: xAxis.portion(point.x),
    bottom: yAxis.portion(point.y),
  }));
  const lines: Point[][] = [];
  if (kind === "line") {
    for (const point of points) {
      const line = lines.at(-1);
      const previous = line?.at(-1);
      if (line && previous?.rowIndex === point.rowIndex - 1) line.push(point);
      else lines.push([point]);
    }
  }
  return {
    points,
    lines: lines.filter((line) => line.length > 1),
    xRange: { min: xAxis.min, max: xAxis.max },
    yRange: { min: yAxis.min, max: yAxis.max },
    zero: kind === "bar" ? yAxis.portion(0) : undefined,
  };
}
