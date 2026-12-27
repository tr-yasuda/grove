import type { SpringProperty } from "../../../src/modules/editor/springMetadataDocument.ts";
import type { IRange } from "monaco-editor/editor/editor.api.js";

export type SpringPropertyContext = (
  | { kind: "key"; prefix: string; appendSeparator: boolean }
  | { kind: "value"; key: string }
) & { range: IRange };

function continues(line: string) {
  let end = line.length;
  while (end > 0 && line[end - 1] === "\\") end--;
  return (line.length - end) % 2 === 1;
}

export function springPropertyContext(
  lineAt: (number: number) => string,
  lineNumber: number,
  column: number,
): SpringPropertyContext | undefined {
  const line = lineAt(lineNumber);
  if (continues(line)) return undefined;
  // A natural comment does not continue even with an unescaped backslash.
  for (let previous = lineNumber - 1; previous > 0; previous--) {
    const priorLine = lineAt(previous);
    if (!continues(priorLine)) break;
    if (!/^[ \t\f]*[#!]/.test(priorLine)) return undefined;
  }
  const start = line.match(/^[ \t\f]*/)?.[0].length ?? 0;
  const key = line.slice(start).match(/^[a-zA-Z0-9_.-]*/)?.[0] ?? "";
  const end = start + key.length;
  const separator = line
    .slice(end)
    .match(/^[ \t\f]*[=:][ \t\f]*|^[ \t\f]+/)?.[0];
  if ((!key && start !== line.length) || (!separator && end !== line.length))
    return undefined;
  const range = (start: number, end: number) => ({
    startColumn: start + 1,
    endColumn: end + 1,
    startLineNumber: lineNumber,
    endLineNumber: lineNumber,
  });
  if (column >= start + 1 && column <= end + 1) {
    return {
      kind: "key",
      prefix: line.slice(start, column - 1),
      appendSeparator: !separator,
      range: range(start, end),
    };
  }
  if (
    !separator ||
    column < end + separator.length + 1 ||
    column > line.length + 1
  )
    return undefined;
  const valueStart = end + separator.length;
  const rawValue = line.slice(valueStart);
  const decoded = rawValue.replace(
    /\\(?:u([\da-fA-F]{4})|(.))/g,
    (_, hex: string | undefined, escaped: string) =>
      hex ? String.fromCharCode(Number.parseInt(hex, 16)) : escaped,
  );
  if (/[$#]\{/.test(decoded)) return undefined;
  return { kind: "value", key, range: range(valueStart, line.length) };
}

type HintValue = NonNullable<SpringProperty["values"]>[number]["value"];

export function springPropertyValue(value: HintValue): string | undefined {
  if (
    Array.isArray(value) &&
    value.some(
      (item) =>
        typeof item === "string" &&
        (!item || item.includes(",") || item.trim() !== item),
    )
  )
    return undefined;
  const literal = String(value);
  if (/[$#]\{/.test(literal)) return undefined;
  return (
    literal
      .replace(/\\/g, "\\\\")
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t")
      .replace(/\f/g, "\\f")
      // Spring Boot reads properties as ISO-8859-1 and decodes each UTF-16 escape separately.
      .replace(
        /[^ -~]/g,
        (unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"),
      )
      .replace(/^ +/, (spaces) => "\\ ".repeat(spaces.length))
      // An implicit whitespace separator would absorb a leading colon or equals.
      .replace(/^[:=]/, "\\$&")
  );
}
