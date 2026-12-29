import type { parse } from "@babel/parser";
import {
  MAX_EDITOR_SCRIPT_SOURCE_CODE_UNITS,
  parseEditorScript,
} from "./parseEditorScript.ts";

type TextSpan = { start: number; end: number };

function isTextSpan(value: unknown): value is TextSpan {
  return (
    typeof value === "object" &&
    value !== null &&
    "start" in value &&
    typeof value.start === "number" &&
    "end" in value &&
    typeof value.end === "number"
  );
}

type Statement = ReturnType<typeof parse>["program"]["body"][number];
type IfStatement = Extract<Statement, { type: "IfStatement" }>;

function selectedIf(root: unknown, start: number, end: number) {
  const candidates: unknown[] = [root];
  while (candidates.length) {
    const node = candidates.pop();
    if (!isTextSpan(node) || node.start > start || node.end < end) continue;
    if (
      "type" in node &&
      node.type === "IfStatement" &&
      node.start === start &&
      node.end === end
    )
      return node as IfStatement;
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const entry of child) candidates.push(entry);
      } else if (child && typeof child === "object") candidates.push(child);
    }
  }
}

const NEXT_LINE_DIRECTIVE =
  /@ts-(?:expect-error|ignore)\b|\b(?:eslint|oxlint)-disable-next-line\b|\b(?:prettier|biome|deno-lint)-ignore\b|\b(?:istanbul|c8|v8)\s+ignore\s+(?:next|if|else)\b/u;
const INLINE_DIRECTIVE =
  /@ts-(?:check|nocheck)\b|@jsx(?:Runtime|ImportSource|Frag)?\b|\b(?:eslint|oxlint)(?:(?:-disable(?:-line)?|-enable)\b|\s+['"@/\w-]+\s*:)/u;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;

function joinWouldChangeComment(
  source: string,
  comments: readonly TextSpan[],
  tokens: readonly TextSpan[],
  outer: TextSpan,
  left: TextSpan,
  right: TextSpan,
  block: TextSpan,
) {
  if (!comments.length) return false;
  const commentStarts = new Set(comments.map((comment) => comment.start));
  function previousCodeLine(beforeLine: number) {
    const previous = tokens.findLast(
      (token) => token.end <= beforeLine && !commentStarts.has(token.start),
    );
    return lineStart(source, previous?.end ?? 0);
  }

  const outerLineStart = lineStart(source, outer.start);
  const previousOuterCodeLine = previousCodeLine(outerLineStart);
  const outerClosingLineEnd = lineEnd(source, outer.end);
  const keptOpeningLineEnd = lineEnd(source, block.start);
  const keptClosingLineStart = lineStart(source, block.end);
  const previousKeptCodeLine = previousCodeLine(keptClosingLineStart);
  return comments.some((comment) => {
    const { start, end } = comment;
    const text = source.slice(start, end);
    if (end <= outer.start)
      return (
        (end >= previousOuterCodeLine && NEXT_LINE_DIRECTIVE.test(text)) ||
        (end >= outerLineStart && INLINE_DIRECTIVE.test(text))
      );
    if (start >= outer.end)
      return start < outerClosingLineEnd && isDirective(text);
    if (start >= block.start && end <= block.end)
      return (
        ((start < keptOpeningLineEnd || end >= keptClosingLineStart) &&
          isDirective(text)) ||
        // Code after the removed outer brace can end up on the kept closing line.
        (end >= previousKeptCodeLine && NEXT_LINE_DIRECTIVE.test(text))
      );
    const insideCondition = [left, right].some(
      (condition) => start >= condition.start && end <= condition.end,
    );
    return !insideCondition || isDirective(text);
  });
}

function isDirective(text: string) {
  return NEXT_LINE_DIRECTIVE.test(text) || INLINE_DIRECTIVE.test(text);
}

function lineStart(source: string, position: number) {
  while (position > 0 && !LINE_BREAK.test(source[position - 1])) position--;
  return position;
}

function lineEnd(source: string, position: number) {
  const offset = source.slice(position).search(LINE_BREAK);
  return offset === -1 ? source.length : position + offset;
}

function lineIndent(source: string, position: number) {
  const prefix = source.slice(lineStart(source, position), position);
  return /^[ \t]*$/u.test(prefix) ? prefix : undefined;
}

function dedentBlock(
  source: string,
  block: TextSpan,
  outerStart: number,
  innerStart: number,
  tokens: readonly TextSpan[],
) {
  const original = source.slice(block.start, block.end);
  const outerIndent = lineIndent(source, outerStart);
  const innerIndent = lineIndent(source, innerStart);
  if (
    outerIndent === undefined ||
    !innerIndent?.startsWith(outerIndent) ||
    innerIndent === outerIndent
  )
    return original;

  const portions: string[] = [];
  let previous = block.start;
  let tokenIndex = 0;
  for (const newline of original.matchAll(/\r\n|[\r\n\u2028\u2029]/gu)) {
    const line = block.start + newline.index + newline[0].length;
    if (!source.startsWith(innerIndent, line)) continue;
    const from = line + outerIndent.length;
    const to = line + innerIndent.length;
    while (tokens[tokenIndex] && tokens[tokenIndex].end <= from) tokenIndex++;
    // A multiline token can include semantically significant leading whitespace.
    if (tokens[tokenIndex] && tokens[tokenIndex].start < to) continue;
    portions.push(source.slice(previous, from));
    previous = to;
  }
  portions.push(source.slice(previous, block.end));
  return portions.join("");
}

export function joinIfText(
  source: string,
  path: string,
  selectionStart: number,
  selectionEnd: number,
) {
  if (source.length > MAX_EDITOR_SCRIPT_SOURCE_CODE_UNITS)
    return { kind: "sourceLimit" } as const;
  const selection = source.slice(selectionStart, selectionEnd);
  const text = selection.trimStart();
  const start = selectionStart + selection.length - text.length;
  const end = start + text.trimEnd().length;

  const syntax = parseEditorScript(source, path, {
    createParenthesizedExpressions: true,
    attachComment: false,
    tokens: true,
  });
  if (!syntax) return { kind: "syntax" } as const;
  const { parsed } = syntax;

  const outer = selectedIf(parsed.program, start, end);
  if (
    !outer ||
    outer.alternate ||
    outer.consequent.type !== "BlockStatement" ||
    outer.consequent.body.length !== 1
  )
    return { kind: "selection" } as const;
  const [inner] = outer.consequent.body;
  if (
    inner.type !== "IfStatement" ||
    inner.alternate ||
    inner.consequent.type !== "BlockStatement"
  )
    return { kind: "selection" } as const;
  const { test: left } = outer;
  const { test: right, consequent: block } = inner;
  if (
    !isTextSpan(inner) ||
    !isTextSpan(left) ||
    !isTextSpan(right) ||
    !isTextSpan(block)
  )
    return { kind: "syntax" } as const;
  const tokens = (parsed.tokens ?? []).filter(isTextSpan);
  const commentNodes: readonly unknown[] = parsed.comments ?? [];
  const comments = commentNodes.filter(isTextSpan);
  if (
    joinWouldChangeComment(
      source,
      comments,
      tokens,
      { start, end },
      left,
      right,
      block,
    )
  )
    return { kind: "comment" } as const;

  const first = source.slice(left.start, left.end);
  const second = source.slice(right.start, right.end);
  const retained = dedentBlock(source, block, start, inner.start, tokens);
  return {
    kind: "ready",
    replacement:
      source.slice(0, start) +
      `if ((${first}) && (${second})) ${retained}` +
      source.slice(end),
  } as const;
}
