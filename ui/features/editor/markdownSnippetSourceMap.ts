type SnippetLine = {
  codeStart: number;
  codeTextStart: number;
  sourceStart: number;
  sourceTextStart: number;
};

export function markdownSnippetSourceMap(
  source: string,
  text: string,
  sourceOffset: number,
) {
  const sourceParts = source.split(/(\r\n?|\n)/);
  const lines: SnippetLine[] = [];
  let sourceStart = 0;
  let codeStart = 0;
  let offset: number | undefined;

  for (const [index, codeLine] of text.split("\n").entries()) {
    const sourceLine = sourceParts[index * 2] ?? "";
    const lineEnding = sourceParts[index * 2 + 1] ?? "";
    let codeIndent = 0;
    let removed = sourceLine.length - codeLine.length;
    if (!sourceLine.endsWith(codeLine)) {
      // Marked may cut into a tab and preserve its remaining columns as spaces.
      removed = /^ {0,3}\t/.exec(sourceLine)?.[0].length ?? 0;
      const remainder = sourceLine.slice(removed);
      codeIndent = codeLine.length - remainder.length;
      if (
        removed === 0 ||
        !codeLine.endsWith(remainder) ||
        !/^ +$/.test(codeLine.slice(0, codeIndent))
      )
        throw new RangeError("Cannot map the Markdown code indentation");
    } else if (!/^ *$/.test(sourceLine.slice(0, removed))) {
      throw new RangeError("Cannot map the Markdown code indentation");
    }

    const sourceTextStart = sourceStart + removed;
    const codeTextStart = codeStart + codeIndent;
    const sourceEnd = sourceStart + sourceLine.length;
    if (
      index * 2 < sourceParts.length &&
      sourceOffset >= sourceTextStart &&
      sourceOffset <= sourceEnd
    )
      offset = codeTextStart + sourceOffset - sourceTextStart;
    lines.push({ sourceStart, sourceTextStart, codeStart, codeTextStart });
    sourceStart = sourceEnd + lineEnding.length;
    codeStart += codeLine.length + 1;
  }
  if (sourceStart !== source.length)
    throw new RangeError("Cannot map the Markdown code lines");

  function sourcePosition(position: number, exclusiveEnd: boolean) {
    let lower = 0;
    let upper = lines.length;
    while (upper - lower > 1) {
      const middle = Math.floor((lower + upper) / 2);
      if (lines[middle].codeStart <= position) lower = middle;
      else upper = middle;
    }
    const line = lines[lower];
    if (exclusiveEnd && position === line.codeStart) return line.sourceStart;
    if (position < line.codeTextStart)
      return line.sourceTextStart - Number(!exclusiveEnd);
    return line.sourceTextStart + position - line.codeTextStart;
  }

  return {
    offset,
    sourceRange(from: number, to: number) {
      const start = sourcePosition(from, false);
      return {
        from: start,
        to: from === to ? start : sourcePosition(to, true),
      };
    },
  };
}
