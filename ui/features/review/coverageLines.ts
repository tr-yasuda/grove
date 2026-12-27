import type { editor } from "monaco-editor/editor/editor.api.js";

export type CoverageStatus = "covered" | "uncovered" | "unrecorded";
export type Range = { start: number; end: number };

export function coverageOfAddedLines(
  changes: readonly Pick<
    editor.ILineChange,
    "modifiedStartLineNumber" | "modifiedEndLineNumber"
  >[],
  hits: ReadonlyMap<number, boolean>,
) {
  const ranges: Record<CoverageStatus, Range[]> = {
    covered: [],
    uncovered: [],
    unrecorded: [],
  };
  const reported = Array.from(hits.entries()).sort(
    ([left], [right]) => left - right,
  );
  function append(status: CoverageStatus, start: number, end: number) {
    if (end < start) return;
    const statusRanges = ranges[status];
    const previous = statusRanges.at(-1);
    if (previous?.end === start - 1) previous.end = end;
    else statusRanges.push({ start, end });
  }

  let nextRecord = 0;
  for (const {
    modifiedStartLineNumber: start,
    modifiedEndLineNumber: end,
  } of changes) {
    if (end < start || end === 0) continue;
    while (reported[nextRecord] && reported[nextRecord]![0] < start)
      nextRecord++;
    let nextLine = start;
    for (
      let hit = reported[nextRecord];
      hit && hit[0] <= end;
      hit = reported[++nextRecord]
    ) {
      const [line, covered] = hit;
      append("unrecorded", nextLine, line - 1);
      append(covered ? "covered" : "uncovered", line, line);
      nextLine = line + 1;
    }
    append("unrecorded", nextLine, end);
  }
  return ranges;
}
