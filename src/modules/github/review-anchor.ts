export function matchesReviewAnchor(
  patch: string,
  anchor: {
    side: "LEFT" | "RIGHT";
    line: number;
    startLine?: number;
    excerpt: string;
  },
): boolean {
  const isLeft = anchor.side === "LEFT";
  for (const hunk of patch.split(/(?=^@@ )/m)) {
    const [header, ...rows] = hunk.split("\n");
    const positions = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(
      header,
    );
    if (!positions) continue;

    const firstLine = Number(positions[isLeft ? 1 : 3]);
    const start = (anchor.startLine ?? anchor.line) - firstLine;
    const end = anchor.line - firstLine;
    if (start < 0) continue;

    const lines = rows.filter(
      (line) => line !== "" && line !== "\\ No newline at end of file",
    );
    if (lines.some((line) => !/^[ +-]/.test(line))) continue;
    const leftLines = lines.filter((line) => !line.startsWith("+"));
    const rightLines = lines.filter((line) => !line.startsWith("-"));
    if (
      leftLines.length !== Number(positions[2] ?? 1) ||
      rightLines.length !== Number(positions[4] ?? 1)
    ) {
      continue;
    }
    const sideLines = isLeft ? leftLines : rightLines;
    if (end >= sideLines.length) continue;
    if (
      isLeft &&
      (!sideLines[start].startsWith("-") || !sideLines[end].startsWith("-"))
    ) {
      continue;
    }
    if (
      sideLines
        .slice(start, end + 1)
        .map((line) => line.slice(1))
        .join("\n") === anchor.excerpt
    ) {
      return true;
    }
  }
  return false;
}
