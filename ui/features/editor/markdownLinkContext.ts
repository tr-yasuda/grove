import { markdownMathExtension } from "../preview/markdownMathTokens.ts";
import { decodeHTMLStrict } from "entities";
import { Marked } from "marked";
import { isAbsoluteMarkdownLinkReference } from "../preview/markdownLinkTarget.ts";
import { BoundedTableTokenizer } from "../preview/markdownTableTokenizer.ts";

export type MarkdownLinkContext = {
  kind: "path" | "heading";
  start: number;
  end: number;
  prefix: string;
  href: string;
  image: boolean;
};

class MarkdownCompletionTokenizer extends BoundedTableTokenizer {
  private readonly marker: string;
  ambiguous = false;

  constructor(marker: string) {
    super();
    this.marker = marker;
  }

  override tag(source: string) {
    const token = super.tag(source);
    if (!token && source.startsWith("<!--") && source.includes(this.marker))
      this.ambiguous = true;
    return token;
  }

  override codespan(source: string) {
    const token = super.codespan(source);
    if (!token && source.startsWith("`") && source.includes(this.marker))
      this.ambiguous = true;
    return token;
  }

  override link(source: string) {
    const inRawBlock = this.lexer.state.inRawBlock;
    const token = super.link(source);
    if (
      inRawBlock &&
      token?.href.startsWith(this.marker) &&
      token.raw.includes(this.marker)
    )
      this.ambiguous = true;
    return token;
  }
}

function unusedDestinationMarker(source: string) {
  const used = new Set(
    Array.from(
      source.matchAll(/grove-link-destination-(\d+)-/g),
      ([, id]) => id,
    ),
  );
  let id = 0;
  while (used.has(String(id))) id++;
  return `grove-link-destination-${id}-`;
}

function linkDestination(source: string, opening: number, lineEnd: number) {
  let start = opening + 2;
  while (source[start] === " " || source[start] === "\t") start++;
  const angle = source[start] === "<";
  if (angle) start++;

  let end = start;
  let openParens = 0;
  for (; end < lineEnd; end++) {
    const character = source[end];
    if (
      character === "\\" &&
      end + 1 < lineEnd &&
      (angle || source.charCodeAt(end + 1) > 32)
    ) {
      end++;
      continue;
    }
    if (angle) {
      if (character === ">") break;
      if (character === "<") return undefined;
      continue;
    }
    if (source.charCodeAt(end) <= 32) break;
    if (character === "(") openParens++;
    if (character === ")") {
      if (openParens === 0) break;
      openParens--;
    }
  }

  const hasClosingAngle = angle && source[end] === ">";
  const afterDestination = end + Number(hasClosingAngle);
  const tail = source.slice(afterDestination, lineEnd);
  const titleWithoutClosingParenthesis =
    /^[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))[ \t]*$/;
  const needsParenthesis =
    /^[ \t]*$/.test(tail) || titleWithoutClosingParenthesis.test(tail);
  const closing = needsParenthesis
    ? (angle && !hasClosingAngle ? ">" : "") + ")".repeat(openParens + 1)
    : "";
  return { start, end, closing };
}

function fragmentSourceRange(
  href: string,
  rawHref: string,
  punctuationEscape: RegExp,
) {
  const characterReferences =
    /&(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);|#/g;
  for (const match of href.matchAll(characterReferences)) {
    if (decodeHTMLStrict(match[0]) !== "#") continue;
    let start = match.index;
    let end = start + match[0].length;
    // Marked strips punctuation escapes from href, while editor ranges count those backslashes.
    for (const escape of rawHref.matchAll(punctuationEscape)) {
      if (escape.index >= end) break;
      if (escape.index < start) start++;
      end++;
    }
    return { start, end, pathHref: href.slice(0, match.index) };
  }
}

export function markdownLinkContext(
  source: string,
  offset: number,
): MarkdownLinkContext | undefined {
  if (!Number.isInteger(offset) || offset < 2 || offset > source.length)
    return undefined;

  const opening = source.lastIndexOf("](", offset - 2);
  if (
    opening <=
    Math.max(
      source.lastIndexOf("\n", offset - 1),
      source.lastIndexOf("\r", offset - 1),
    )
  )
    return undefined;

  const nextLine = /[\r\n]/.exec(source.slice(offset));
  const lineEnd = nextLine ? offset + nextLine.index : source.length;
  const destination = linkDestination(source, opening, lineEnd);
  if (!destination) return undefined;
  const { start, end, closing } = destination;
  if (offset < start || offset > end) return undefined;
  const rawHref = source.slice(start, end);

  const marker = unusedDestinationMarker(source);
  // Keep the destination characters so backticks and comment boundaries remain
  // visible to the lexer even when their contents look like an inline link.
  const markedSource = source.slice(0, start) + marker + source.slice(start);
  if (closing && nextLine && probeLink(markedSource, marker)?.multiline) return;
  const boundary = lineEnd + marker.length;
  const probe = closing
    ? markedSource.slice(0, boundary) + closing + markedSource.slice(boundary)
    : markedSource;
  const link = probeLink(probe, marker);
  if (!link || link.multiline || isAbsoluteMarkdownLinkReference(link.href))
    return undefined;
  const { href: parsedHref, image } = link;

  const fragment = fragmentSourceRange(parsedHref, rawHref, link.punctuation);
  const href = fragment?.pathHref ?? parsedHref;
  if (decodeHTMLStrict(href).includes("?")) return;
  if (fragment && offset > start + fragment.start) {
    const fragmentStart = start + fragment.end;
    if (offset < fragmentStart) return undefined;
    return {
      kind: "heading",
      start: fragmentStart,
      end,
      prefix: source.slice(fragmentStart, offset),
      href,
      image,
    };
  }

  return {
    kind: "path",
    start,
    end: fragment ? start + fragment.start : end,
    prefix: source.slice(start, offset),
    href,
    image,
  };
}

function probeLink(probe: string, marker: string) {
  const markdown = new Marked();
  if (probe.includes("$")) markdown.use(markdownMathExtension());
  const tokenizer = new MarkdownCompletionTokenizer(marker);
  const tokens = markdown.lexer(probe, { ...markdown.defaults, tokenizer });
  if (tokenizer.ambiguous) return undefined;
  let link:
    | { href: string; image: boolean; multiline: boolean; punctuation: RegExp }
    | undefined;
  markdown.walkTokens(tokens, (token) => {
    if (
      (token.type === "link" || token.type === "image") &&
      token.href.startsWith(marker) &&
      token.raw.includes(marker)
    )
      link = {
        href: token.href.slice(marker.length),
        image: token.type === "image",
        multiline: /[\r\n]/.test(token.raw),
        punctuation: tokenizer.rules.inline.anyPunctuation,
      };
  });
  return link;
}
