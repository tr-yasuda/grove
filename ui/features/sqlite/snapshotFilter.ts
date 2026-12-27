const MIN_SQLITE_INTEGER = -9_223_372_036_854_775_808n;
const MAX_SQLITE_INTEGER = 9_223_372_036_854_775_807n;

export const snapshotFilterTypes = ["text", "integer", "real", "null"] as const;
export type SnapshotFilterType = (typeof snapshotFilterTypes)[number];

export type SnapshotFilter = { column: number } & (
  | { type: "null" }
  | { type: Exclude<SnapshotFilterType, "null">; value: string }
);

type SnapshotFilterValue =
  | { type: "null" }
  | { type: "text" | "integer"; value: string }
  | { type: "real"; value: number };

export function parseSnapshotFilterValue(
  filter: SnapshotFilter,
): SnapshotFilterValue | undefined {
  if (filter.type === "null") return { type: "null" };
  if (typeof filter.value !== "string") return undefined;
  // SQLite can replace unpaired UTF-16 surrogates when converting encodings.
  if (filter.type === "text")
    return /[\uD800-\uDFFF]/u.test(filter.value)
      ? undefined
      : { type: "text", value: filter.value };

  const text = filter.value.trim();
  if (filter.type === "integer") {
    const decimal = text.replace(/^([+-]?)0+(?=[0-9])/u, "$1");
    if (decimal.length > 20 || !/^[+-]?[0-9]+$/u.test(decimal))
      return undefined;
    const integer = BigInt(decimal);
    if (integer < MIN_SQLITE_INTEGER || integer > MAX_SQLITE_INTEGER)
      return undefined;
    return { type: "integer", value: integer.toString() };
  }
  if (
    filter.type === "real" &&
    /^[+-]?(?:Infinity|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$/u.test(
      text,
    )
  ) {
    const real = Number(text);
    if (Number.isFinite(real) || text.endsWith("Infinity"))
      return { type: "real", value: real };
  }
  return undefined;
}
