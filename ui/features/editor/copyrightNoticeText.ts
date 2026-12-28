import { originalEndings } from "./lineEndings.ts";

const copyright =
  /\b(?:copyright|SPDX-FileCopyrightText)\b|©|\(c\)\s*\d|著作権/iu;
const licenseTerms =
  /^(?:(?:the )?(?:MIT License|Apache License|BSD License|ISC License|GNU (?:General|Lesser|Affero)|Mozilla Public License|Creative Commons)|licensed under|released under|redistribution and use|permission is hereby granted|this (?:file|program|software) is (?:licensed|free software))\b/iu;
const pythonFile = /\.pyw?$/i;
const pythonEncoding = /^[ \t\f]*#.*?coding[:=][ \t]*[-\w.]+/u;
const directive =
  /^(?:@\w|#\s*source(?:Mapping)?URL\b|(?:eslint|jshint|jslint|biome-ignore|deno-lint-ignore|oxlint|prettier-ignore|shellcheck|compdef|autoload|SBATCH|PBS|SPDX-License-Identifier)\b)|@(?:ts-|flow\b|noflow\b|vitest-environment\b|jest-environment\b|jsx\w*\b)/u;

export type CopyrightNoticeIssue =
  | "unsupported"
  | "existingNotice"
  | "oldNoticeMissing"
  | "ambiguousNotice"
  | "unchanged"
  | "lineEndings"
  | "invalidNotice"
  | "protectedComment";

type CopyrightNoticeEdit = {
  kind: "edit";
  start: number;
  end: number;
  text: string;
};

type NoticePlan = CopyrightNoticeEdit | { kind: CopyrightNoticeIssue };

export function copyrightCommentPrefix(path: string) {
  if (/\.(?:[cm]?[jt]s|[jt]sx|java)$/i.test(path)) return "//";
  if (pythonFile.test(path) || /\.(?:sh|bash|zsh)$/i.test(path)) return "#";
  return undefined;
}

function lineEnd(source: string, start: number) {
  const newline = source.indexOf("\n", start);
  return newline === -1 ? source.length : newline + 1;
}

function pythonEncodingDeclaration(source: string) {
  // Python only reads an encoding on line 1, or on line 2 after a comment or blank line.
  const firstEnd = lineEnd(source, 0);
  const first = source.slice(0, firstEnd);
  if (pythonEncoding.test(first)) return { line: 1, end: firstEnd };
  if (/^[ \t\f]*(?:#|\r?\n|$)/u.test(first)) {
    const secondEnd = lineEnd(source, firstEnd);
    if (pythonEncoding.test(source.slice(firstEnd, secondEnd)))
      return { line: 2, end: secondEnd };
  }
}

function preambleEnd(path: string, source: string) {
  const firstEnd = lineEnd(source, 0);
  if (
    source.startsWith("#!") ||
    (/\.zsh$/i.test(path) && /^#(?:compdef|autoload)\b/u.test(source))
  )
    return firstEnd;
  return 0;
}

export function planCopyrightNotice(
  path: string,
  source: string,
  notice: string,
  previous: string,
  fallbackEol = "\n",
): NoticePlan {
  const prefix = copyrightCommentPrefix(path);
  if (!prefix) return { kind: "unsupported" };
  const endings = originalEndings(source);
  if (endings === "mixed" || endings === "CR") return { kind: "lineEndings" };
  const isPython = pythonFile.test(path);
  const eol =
    endings === "none" ? fallbackEol : endings === "CRLF" ? "\r\n" : "\n";
  const invalidCharacters = [notice, previous].some(
    (text) =>
      text.includes("\0") ||
      /[\u2028\u2029]/u.test(text) ||
      (/\.java$/i.test(path) && text.includes("\\u")),
  );
  if (!notice.trim() || invalidCharacters) return { kind: "invalidNotice" };
  const noticeLines = notice.split(/\r\n?|\n/u);
  const previousLines = previous.trim() ? previous.split(/\r\n?|\n/u) : [];
  if (
    [...noticeLines, ...previousLines].some(
      (line) =>
        directive.test(line.trimStart()) ||
        licenseTerms.test(line.trimStart()) ||
        (isPython && pythonEncoding.test(`# ${line}`)),
    ) ||
    previousLines.filter((line) => copyright.test(line)).length > 1
  )
    return { kind: "protectedComment" };

  const asLine = (line: string, space: string) =>
    line ? `${prefix}${space}${line}` : prefix;
  const asComment = (lines: string[], space: string, indent: string) =>
    lines.map((line) => asLine(line, space)).join(eol + indent);
  const preamble = preambleEnd(path, source);
  const encoding = isPython ? pythonEncodingDeclaration(source) : undefined;
  const headerToken =
    prefix === "#"
      ? /\s+|#[^\r\n]*/uy
      : /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)/uy;
  const matchingComment = (
    lines: string[],
    content: string,
    offset: number,
    indent: string,
  ) => {
    if (!lines.length) return undefined;
    const separator = content.at(prefix.length);
    const lineSpacing =
      separator === " " || separator === "\t" ? separator : "";
    // A marker-only line has no separator from which to infer the block's style.
    const spaces = content === prefix ? [" ", "\t", ""] : [lineSpacing];
    for (const space of spaces) {
      if (content !== asLine(lines[0] ?? "", space)) continue;
      const text = asComment(lines, space, indent);
      const end = offset + text.length;
      if (
        source.startsWith(text, offset) &&
        (end === source.length || source.startsWith(eol, end))
      )
        return { space, text };
    }
  };
  headerToken.lastIndex = preamble;
  let existing = false;
  let current = false;
  let replacement: CopyrightNoticeEdit | undefined;
  for (
    let token = headerToken.exec(source);
    token;
    token = headerToken.exec(source)
  ) {
    const [content] = token;
    existing ||= copyright.test(content);
    if (!content.startsWith(prefix) || content.startsWith("///")) continue;
    const offset = token.index;
    const lineStart =
      offset === 0 ? 0 : source.lastIndexOf("\n", offset - 1) + 1;
    const indent = source.slice(lineStart, offset);
    if (!/^[ \t]*$/u.test(indent)) continue;
    current ||= Boolean(matchingComment(noticeLines, content, offset, indent));
    const old = matchingComment(previousLines, content, offset, indent);
    if (!old) continue;
    const directiveStart = prefix === "//" ? "/" : "!";
    if (
      !old.space &&
      [...previousLines, ...noticeLines].some((line) =>
        line.startsWith(directiveStart),
      )
    )
      return { kind: "protectedComment" };
    const text = asComment(noticeLines, old.space, indent);
    if (old.text === text) continue;
    if (replacement) return { kind: "ambiguousNotice" };
    replacement = {
      kind: "edit",
      start: offset,
      end: offset + old.text.length,
      text,
    };
  }
  if (replacement) {
    if (current) return { kind: "ambiguousNotice" };
    if (isPython) {
      // Adding or removing lines before an encoding can change whether Python reads it.
      const next =
        source.slice(0, replacement.start) +
        replacement.text +
        source.slice(replacement.end);
      if (pythonEncodingDeclaration(next)?.line !== encoding?.line)
        return { kind: "protectedComment" };
    }
    return replacement;
  }
  if (current) return { kind: "unchanged" };
  if (previousLines.length) return { kind: "oldNoticeMissing" };
  if (existing) return { kind: "existingNotice" };

  const start = encoding?.end ?? preamble;
  const text = asComment(noticeLines, " ", "");
  const before = start > 0 && source[start - 1] !== "\n" ? eol : "";
  const after =
    start === source.length
      ? source.endsWith(eol)
        ? eol
        : ""
      : source.startsWith(eol, start)
        ? eol
        : eol + eol;
  return { kind: "edit", start, end: start, text: before + text + after };
}
