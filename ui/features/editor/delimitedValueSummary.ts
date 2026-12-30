export function delimitedValueSummary(values: readonly string[]) {
  const rowsByValue = new Map<string, number[]>();
  values.forEach((value, row) => {
    const rows = rowsByValue.get(value);
    if (rows) rows.push(row);
    else rowsByValue.set(value, [row]);
  });
  return rowsByValue;
}
