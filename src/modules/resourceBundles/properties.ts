import type { PropertyDefinition } from "./contracts.ts";

const leadingWhitespace = /^[ \t\f]+/;
const separator = /[=:\t\f ]/;
export class PropertyDefinitionLimit extends Error {}

const valueStart = /^[ \t\f]*(?:[=:][ \t\f]*)?/;

export class PropertySyntaxError extends Error {
  readonly line: number;

  constructor(line: number) {
    super("Malformed Unicode escape in .properties");
    this.line = line;
  }
}

function decode(input: string, line: number) {
  return input.replace(/\\(?:u[\s\S]{0,4}|[\s\S])/g, (escape) => {
    const char = escape[1];
    if (char === "u") {
      const hex = escape.slice(2);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new PropertySyntaxError(line);
      return String.fromCharCode(Number.parseInt(hex, 16));
    }
    switch (char) {
      case "t":
        return "\t";
      case "r":
        return "\r";
      case "n":
        return "\n";
      case "f":
        return "\f";
      default:
        return char;
    }
  });
}

function splitProperty(logicalLine: string, line: number) {
  let keyEnd = 0;
  while (keyEnd < logicalLine.length && !separator.test(logicalLine[keyEnd]))
    keyEnd += logicalLine[keyEnd] === "\\" ? 2 : 1;
  return {
    key: decode(logicalLine.slice(0, keyEnd), line),
    value: decode(logicalLine.slice(keyEnd).replace(valueStart, ""), line),
  };
}

export function parseProperties(
  source: string,
  maxDefinitions = Number.POSITIVE_INFINITY,
) {
  const entries = new Map<string, PropertyDefinition[]>();
  let lineNumber = 0;
  let start = 0;
  let logicalLength = 0;
  let definitions = 0;
  let endedInCrLf = false;
  let parts: string[] = [];
  let raw: string[] = [];
  for (const [physicalLine] of source.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    lineNumber++;
    const naturalLine = physicalLine.replace(/(?:\r\n|\r|\n)$/, "");
    const body = naturalLine.replace(leadingWhitespace, "");
    if (logicalLength === 0 && physicalLine && (!body || /^[#!]/.test(body))) {
      parts = [];
      raw = [];
      continue;
    }
    if (!physicalLine && logicalLength === 0 && endedInCrLf) break;
    if (parts.length === 0) {
      if (!body) continue;
      start = lineNumber;
    }
    if (physicalLine) {
      raw.push(naturalLine);
      endedInCrLf = physicalLine.endsWith("\r\n");
    }
    let last = body.length;
    while (last > 0 && body[last - 1] === "\\") last--;
    const continued = (body.length - last) % 2 === 1;
    const segment = continued ? body.slice(0, -1) : body;
    parts.push(segment);
    logicalLength += segment.length;
    if (continued && physicalLine.length !== naturalLine.length) continue;
    if (++definitions > maxDefinitions) throw new PropertyDefinitionLimit();
    const { key, value } = splitProperty(parts.join(""), start);
    const definition = { line: start, value, sourceText: raw.join("\n") };
    const previous = entries.get(key);
    if (previous) previous.push(definition);
    else entries.set(key, [definition]);
    parts = [];
    raw = [];
    logicalLength = 0;
  }
  return entries;
}
