export type LineRange = { start: number; end: number };
export type ThreeTextChange = { ranges: [LineRange, LineRange, LineRange] };
export type ThreeTextDiff = {
  lines: [string[], string[], string[]];
  changes: ThreeTextChange[];
};

type PairChange = { base: LineRange; candidate: LineRange };
type LineMatch = { base: number; candidate: number };

// 10万行までは行ごとの配列を扱い、LCS 表は候補ごとに最大 2 MiB に制限する。
const maxLinesPerText = 100_000;
const maxLcsCellsPerPair = 1_000_000;
const maxLineEditsBeforeUsingAnchors = 8;

export function compareThreeTexts(
  texts: readonly [string, string, string],
): ThreeTextDiff {
  const lines: ThreeTextDiff["lines"] = [
    splitLines(texts[0]),
    splitLines(texts[1]),
    splitLines(texts[2]),
  ];
  const lineIds = new Map<string, number>();
  const [base, first, second] = lines.map((textLines) =>
    textLines.map((line) => {
      const id = lineIds.get(line);
      if (id !== undefined) return id;
      const nextId = lineIds.size;
      lineIds.set(line, nextId);
      return nextId;
    }),
  );
  const edits = [
    ...comparePair(base, first).map((edit) => ({
      ...edit,
      candidateIndex: 0 as const,
    })),
    ...comparePair(base, second).map((edit) => ({
      ...edit,
      candidateIndex: 1 as const,
    })),
  ].sort((left, right) => left.base.start - right.base.start);
  const changes: ThreeTextChange[] = [];
  const offsets: [number, number] = [0, 0];

  for (let index = 0; index < edits.length;) {
    const start = edits[index].base.start;
    const firstStart = start + offsets[0];
    const secondStart = start + offsets[1];
    let end = start;
    while (index < edits.length && edits[index].base.start <= end) {
      const { base, candidate, candidateIndex } = edits[index++];
      end = Math.max(end, base.end);
      offsets[candidateIndex] +=
        candidate.end - candidate.start - (base.end - base.start);
    }
    changes.push({
      ranges: [
        { start, end },
        { start: firstStart, end: end + offsets[0] },
        { start: secondStart, end: end + offsets[1] },
      ],
    });
  }
  return { lines, changes };
}

function splitLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    if (lines.length === maxLinesPerText)
      throw new RangeError("Too many lines to compare.");
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline + 1;
    lines.push(text.slice(start, end));
    start = end;
  }
  return lines;
}

function trimMatchingEdges(
  base: number[],
  candidate: number[],
  range: PairChange,
): PairChange {
  let { start: baseStart, end: baseEnd } = range.base;
  let { start: candidateStart, end: candidateEnd } = range.candidate;
  while (
    baseStart < baseEnd &&
    candidateStart < candidateEnd &&
    base[baseStart] === candidate[candidateStart]
  ) {
    baseStart++;
    candidateStart++;
  }
  while (
    baseEnd > baseStart &&
    candidateEnd > candidateStart &&
    base[baseEnd - 1] === candidate[candidateEnd - 1]
  ) {
    baseEnd--;
    candidateEnd--;
  }
  return {
    base: { start: baseStart, end: baseEnd },
    candidate: { start: candidateStart, end: candidateEnd },
  };
}

function comparePair(base: number[], candidate: number[]): PairChange[] {
  const range = trimMatchingEdges(base, candidate, {
    base: { start: 0, end: base.length },
    candidate: { start: 0, end: candidate.length },
  });
  const changes: PairChange[] = [];
  let remainingCells = maxLcsCellsPerPair;

  function compareGap(gap: PairChange): void {
    const differing = trimMatchingEdges(base, candidate, gap);
    const baseLength = differing.base.end - differing.base.start;
    const candidateLength = differing.candidate.end - differing.candidate.start;
    if (baseLength === 0 && candidateLength === 0) return;
    if (baseLength === 0 || candidateLength === 0) {
      changes.push(differing);
      return;
    }

    const cells = (baseLength + 1) * (candidateLength + 1);
    if (cells <= remainingCells) {
      remainingCells -= cells;
      compareSmallGap(base, candidate, differing, changes);
      return;
    }

    const candidateLines = new Set(
      candidate.slice(differing.candidate.start, differing.candidate.end),
    );
    for (
      let index = differing.base.start;
      index < differing.base.end;
      index++
    ) {
      if (candidateLines.has(base[index]))
        throw new RangeError("Too many possible matching lines to compare.");
    }
    changes.push(differing);
  }

  const cells =
    (range.base.end - range.base.start + 1) *
    (range.candidate.end - range.candidate.start + 1);
  if (cells <= remainingCells) {
    compareGap(range);
    return changes;
  }

  const lineCountDifference =
    range.base.end -
    range.base.start -
    (range.candidate.end - range.candidate.start);
  if (Math.abs(lineCountDifference) <= maxLineEditsBeforeUsingAnchors) {
    const fewEdits = compareFewLineEdits(base, candidate, range);
    if (fewEdits) return fewEdits;
  }

  let baseStart = range.base.start;
  let candidateStart = range.candidate.start;
  for (const match of orderedUniqueMatches(base, candidate, range)) {
    compareGap({
      base: { start: baseStart, end: match.base },
      candidate: { start: candidateStart, end: match.candidate },
    });
    baseStart = match.base + 1;
    candidateStart = match.candidate + 1;
  }
  compareGap({
    base: { start: baseStart, end: range.base.end },
    candidate: { start: candidateStart, end: range.candidate.end },
  });
  return changes;
}

type EditStep = {
  baseEnd: number;
  candidateEnd: number;
  matchedLines: number;
  previous?: EditStep;
};

function compareFewLineEdits(
  base: number[],
  candidate: number[],
  range: PairChange,
): PairChange[] | undefined {
  let frontier = new Map<number, EditStep>([
    [
      0,
      {
        baseEnd: range.base.start,
        candidateEnd: range.candidate.start,
        matchedLines: 0,
      },
    ],
  ]);
  for (
    let distance = 1;
    distance <= maxLineEditsBeforeUsingAnchors;
    distance++
  ) {
    const nextFrontier = new Map<number, EditStep>();
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const deletion = frontier.get(diagonal - 1);
      const insertion = frontier.get(diagonal + 1);
      const canDelete =
        deletion !== undefined && deletion.baseEnd < range.base.end;
      const canInsert =
        insertion !== undefined && insertion.candidateEnd < range.candidate.end;
      if (!canDelete && !canInsert) continue;

      // Myers 法では、同じ編集回数と行番号差では先へ進んだ経路だけを残せる。
      const deleteLine =
        canDelete && (!canInsert || deletion.baseEnd >= insertion.baseEnd);
      const previous = deleteLine ? deletion : insertion;
      if (!previous) continue;
      let baseEnd = previous.baseEnd + Number(deleteLine);
      let candidateEnd = previous.candidateEnd + Number(!deleteLine);
      let matchedLines = 0;
      while (
        baseEnd < range.base.end &&
        candidateEnd < range.candidate.end &&
        base[baseEnd] === candidate[candidateEnd]
      ) {
        baseEnd++;
        candidateEnd++;
        matchedLines++;
      }

      const step = { baseEnd, candidateEnd, matchedLines, previous };
      if (baseEnd === range.base.end && candidateEnd === range.candidate.end) {
        const changes: PairChange[] = [];
        let current: EditStep = step;
        while (current.previous) {
          const { previous, matchedLines } = current;
          changes.push({
            base: {
              start: previous.baseEnd,
              end: current.baseEnd - matchedLines,
            },
            candidate: {
              start: previous.candidateEnd,
              end: current.candidateEnd - matchedLines,
            },
          });
          current = previous;
        }
        return changes.reverse();
      }
      nextFrontier.set(diagonal, step);
    }
    frontier = nextFrontier;
  }
  return undefined;
}

function compareSmallGap(
  base: number[],
  candidate: number[],
  range: PairChange,
  changes: PairChange[],
): void {
  const baseLength = range.base.end - range.base.start;
  const candidateLength = range.candidate.end - range.candidate.start;
  const rowSize = candidateLength + 1;
  const lengths = new Uint16Array((baseLength + 1) * rowSize);
  for (let line = baseLength - 1; line >= 0; line--) {
    for (let other = candidateLength - 1; other >= 0; other--) {
      const cell = line * rowSize + other;
      lengths[cell] =
        base[range.base.start + line] ===
        candidate[range.candidate.start + other]
          ? lengths[cell + rowSize + 1] + 1
          : Math.max(lengths[cell + rowSize], lengths[cell + 1]);
    }
  }

  let line = 0;
  let other = 0;
  let changeStart = 0;
  let candidateStart = 0;
  function appendChange(): void {
    if (changeStart === line && candidateStart === other) return;
    changes.push({
      base: {
        start: range.base.start + changeStart,
        end: range.base.start + line,
      },
      candidate: {
        start: range.candidate.start + candidateStart,
        end: range.candidate.start + other,
      },
    });
  }

  while (line < baseLength && other < candidateLength) {
    if (
      base[range.base.start + line] === candidate[range.candidate.start + other]
    ) {
      appendChange();
      changeStart = ++line;
      candidateStart = ++other;
    } else if (
      lengths[(line + 1) * rowSize + other] >=
      lengths[line * rowSize + other + 1]
    ) {
      line++;
    } else {
      other++;
    }
  }
  line = baseLength;
  other = candidateLength;
  appendChange();
}

function uniquePositions(
  lines: number[],
  range: LineRange,
): Map<number, number> {
  const positions = new Map<number, number>();
  for (let index = range.start; index < range.end; index++) {
    const line = lines[index];
    positions.set(line, positions.has(line) ? -1 : index);
  }
  return positions;
}

function orderedUniqueMatches(
  base: number[],
  candidate: number[],
  range: PairChange,
): LineMatch[] {
  const basePositions = uniquePositions(base, range.base);
  const candidatePositions = uniquePositions(candidate, range.candidate);
  const ordered: { match: LineMatch; previous: number }[] = [];
  const tails: number[] = [];
  for (const [line, baseIndex] of basePositions) {
    const candidateIndex = candidatePositions.get(line);
    if (
      baseIndex === -1 ||
      candidateIndex === undefined ||
      candidateIndex === -1
    )
      continue;

    // 長さごとに最も手前で終わる組を残すと、候補の行順を保って対応を増やせる。
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ordered[tails[middle]].match.candidate < candidateIndex)
        low = middle + 1;
      else high = middle;
    }
    tails[low] = ordered.length;
    ordered.push({
      match: { base: baseIndex, candidate: candidateIndex },
      previous: low === 0 ? -1 : tails[low - 1],
    });
  }

  const matches: LineMatch[] = [];
  for (
    let index = tails.at(-1) ?? -1;
    index !== -1;
    index = ordered[index].previous
  )
    matches.push(ordered[index].match);
  return matches.reverse();
}
