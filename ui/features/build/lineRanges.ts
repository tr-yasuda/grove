export function formatLineRanges(lineNumbers: readonly number[]): string[] {
  const lines = lineNumbers.toSorted((left, right) => left - right);
  const ranges: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const first = lines[index]!;
    let last = first;
    while (index + 1 < lines.length && lines[index + 1] === last + 1) {
      last++;
      index++;
    }
    ranges.push(first === last ? String(first) : `${first}–${last}`);
  }
  return ranges;
}
