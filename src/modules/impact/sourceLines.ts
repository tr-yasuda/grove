import { createHash } from "node:crypto";

export const RUST_LINE_BREAK = /\r?\n/g;
export const SCRIPT_LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/g;

export function sourceVersion(source: string) {
  // Git may report the original object ID even while reading replacement bytes.
  return createHash("sha256").update(source).digest("hex");
}

const CONTEXT_LINES = 2;
const MAX_CONTEXT_LINE_CHARS = 320;

export function referenceExcerpt(path: string, source: string, line: number) {
  const lines = source.split(
    path.endsWith(".rs") ? RUST_LINE_BREAK : SCRIPT_LINE_BREAK,
  );
  if (line < 1 || line > lines.length) return;
  const start = Math.max(0, line - 1 - CONTEXT_LINES);
  return lines.slice(start, line + CONTEXT_LINES).map((text, offset) => {
    const number = start + offset + 1;
    return {
      number,
      text:
        number !== line && text.length > MAX_CONTEXT_LINE_CHARS
          ? text.slice(0, MAX_CONTEXT_LINE_CHARS) + "…"
          : text,
    };
  });
}
