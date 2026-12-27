import type { SarifColumns, SarifRegion } from "./parseSarifReport.ts";

function sourceOffset(text: string, column: number, columns?: SarifColumns) {
  let offset = column - 1;
  if (columns === "unicodeCodePoints") {
    offset = 0;
    let remaining = column - 1;
    for (const character of text) {
      if (!remaining) break;
      offset += character.length;
      remaining--;
    }
    if (remaining) return;
  }
  if (offset > text.length) return;
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  if (
    before >= 0xd800 &&
    before <= 0xdbff &&
    after >= 0xdc00 &&
    after <= 0xdfff
  )
    return;
  return offset;
}

function sourceLines(
  text: string,
  lineBreak: RegExp,
  startLine: number,
  endLine: number,
) {
  let line = 1;
  let offset = 0;
  let start: { offset: number; end: number } | undefined;
  for (const newline of text.matchAll(lineBreak)) {
    if (line === startLine) start = { offset, end: newline.index };
    if (line === endLine) return { start, end: { offset, end: newline.index } };
    offset = newline.index + newline[0].length;
    line++;
  }
  if (line === startLine) start = { offset, end: text.length };
  if (line === endLine) return { start, end: { offset, end: text.length } };
}

function monacoPosition(text: string, offset: number) {
  let line = 1;
  let start = 0;
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    if (offset <= match.index) break;
    if (offset < match.index + match[0].length) return;
    line++;
    start = match.index + match[0].length;
  }
  return { line, column: offset - start + 1 };
}

export function sarifRange(
  source: string,
  region: SarifRegion,
  columns?: SarifColumns,
  newlines: string[] = ["\r\n", "\n"],
) {
  const text = source.replace(/^\uFEFF/, "");
  if (
    (!columns &&
      (region.startColumn !== undefined ||
        region.endColumn !== undefined ||
        region.charOffset !== undefined)) ||
    !newlines.length ||
    newlines.length > 8 ||
    newlines.some((value) => !value || value.length > 8)
  )
    return;
  const separators = newlines.map((value) =>
    value.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"),
  );
  const lines = sourceLines(
    text,
    new RegExp(separators.join("|"), "g"),
    region.startLine,
    region.endLine,
  );
  if (!lines?.start) return;
  const firstLine = text.slice(lines.start.offset, lines.start.end);
  const lastLine = text.slice(lines.end.offset, lines.end.end);
  const start = sourceOffset(firstLine, region.startColumn ?? 1, columns);
  const end =
    region.endColumn === undefined
      ? lastLine.length
      : sourceOffset(lastLine, region.endColumn, columns);
  if (start === undefined || end === undefined) return;
  const startOffset = lines.start.offset + start;
  const endOffset = lines.end.offset + end;
  if (
    endOffset < startOffset ||
    (region.snippet !== undefined &&
      text.slice(startOffset, endOffset) !== region.snippet)
  )
    return;
  if (region.charOffset !== undefined) {
    const offset = sourceOffset(text, region.charOffset + 1, columns);
    const offsetEnd = sourceOffset(
      text,
      region.charOffset + (region.charLength ?? 0) + 1,
      columns,
    );
    if (offset !== startOffset || offsetEnd !== endOffset) return;
  }
  if (region.byteOffset !== undefined) {
    const encoder = new TextEncoder();
    const bomBytes = source.startsWith("\uFEFF") ? 3 : 0;
    const byteStart =
      bomBytes + encoder.encode(text.slice(0, startOffset)).length;
    const byteLength = encoder.encode(
      text.slice(startOffset, endOffset),
    ).length;
    if (
      byteStart !== region.byteOffset ||
      byteLength !== (region.byteLength ?? 0)
    )
      return;
  }
  const first = monacoPosition(text, startOffset);
  const last = monacoPosition(text, endOffset);
  if (!first || !last) return;
  return {
    startLineNumber: first.line,
    startColumn: first.column,
    endLineNumber: last.line,
    endColumn: last.column,
  };
}
