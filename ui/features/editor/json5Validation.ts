import JSON5 from "json5";
import type { Issue } from "./validate.ts";

export function checkJson5(text: string): Issue[] {
  // JSON5 counts only LF as a new line, while Monaco also splits at CR.
  const source = text.replace(/\r\n?/g, "\n");
  try {
    if (/[\u2028\u2029]/.test(source)) parseWithSeparatorWarning(source);
    else JSON5.parse<unknown>(source);
    return [];
  } catch (error) {
    if (
      !(error instanceof SyntaxError) ||
      !("lineNumber" in error) ||
      !("columnNumber" in error) ||
      typeof error.lineNumber !== "number" ||
      typeof error.columnNumber !== "number"
    ) {
      throw error;
    }
    const lines = source.split("\n");
    // The parser has already consumed an invalid newline or character.
    const atNewline = error.columnNumber === 0 && error.lineNumber > 1;
    const line = atNewline ? error.lineNumber - 1 : error.lineNumber;
    const lineText = lines[line - 1] ?? "";
    let offset = atNewline
      ? lineText.length
      : Math.min(Math.max(0, error.columnNumber - 1), lineText.length);
    if ((lineText.codePointAt(offset - 1) ?? 0) > 0xffff) offset--;
    const width = (lineText.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
    return [
      {
        line,
        column: offset + 1,
        endColumn: Math.min(offset + width, lineText.length) + 1,
        message: error.message.replace(/ at \d+:\d+$/, ""),
      },
    ];
  }
}

// json5 2.2.3 has no option to limit its warning per separator. Only intercept
// that warning for the duration of a synchronous parse in the validation worker.
function parseWithSeparatorWarning(source: string) {
  let reported = false;
  /* oxlint-disable no-console -- The warning is emitted by json5 through console.warn. */
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (
      typeof args[0] === "string" &&
      /^JSON5: '\\u202[89]' in strings /.test(args[0])
    ) {
      if (reported) return;
      reported = true;
    }
    warn(...args);
  };
  try {
    JSON5.parse<unknown>(source);
  } finally {
    console.warn = warn;
  }
  /* oxlint-enable no-console */
}
