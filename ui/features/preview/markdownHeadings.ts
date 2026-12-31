import { decodeHTMLStrict } from "entities";
import {
  marked,
  Marked,
  Parser,
  TextRenderer,
  type Token,
  type Tokens,
} from "marked";

type MarkdownHeading = {
  line: number;
  depth: number;
  label: string;
  slug: string;
  omitted: boolean;
};

class HeadingTextRenderer extends TextRenderer {
  override html(): string {
    return "";
  }

  override text(token: Tokens.Text | Tokens.Escape | Tokens.Tag): string {
    return token.type === "escape" ? token.text : decodeHTMLStrict(token.text);
  }

  override link(token: Tokens.Link): string {
    return token.autolink ? token.text : super.link(token);
  }
}

const headingParser = new Parser();
const headingTextRenderer = new HeadingTextRenderer();
headingTextRenderer.parser = headingParser;

export function headingText(token: Tokens.Heading): string {
  return headingParser
    .parseInline(token.tokens, headingTextRenderer)
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
}

export function headingSlugger(): (label: string) => string {
  const occupied = new Map<string, number>();
  return (label) => {
    const base = label
      .trim()
      .toLowerCase()
      .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
      .replaceAll(" ", "-");
    if (!base) return "";
    let slug = base;
    let suffix = occupied.get(base) ?? 0;
    while (occupied.has(slug)) slug = `${base}-${++suffix}`;
    occupied.set(base, suffix);
    occupied.set(slug, 0);
    return slug;
  };
}

function isHeading(token: Token): token is Tokens.Heading {
  return token.type === "heading";
}

function markdownBlocks(source: string) {
  const offsets: number[] = [];
  let topLevelTokens: Token[] | undefined;
  let previousOffset = 0;
  const markdown = new Marked({
    extensions: [
      {
        name: "groveMarkdownBlockOffsets",
        level: "block",
        tokenizer(remaining, tokens) {
          topLevelTokens ??= tokens;
          if (tokens !== topLevelTokens) return;
          // Marked may merge tokens or adjust raw text. Its remaining source gives the original offset.
          if (tokens.length > offsets.length) offsets.push(previousOffset);
          previousOffset = source.length - remaining.length;
        },
      },
    ],
  });
  const tokens = markdown.lexer(source);
  if (tokens.length > offsets.length) offsets.push(previousOffset);
  return { tokens, offsets };
}

export function markdownHeadings(text: string): {
  headings: MarkdownHeading[];
  markers: number[];
  boundaries: number[];
} {
  const source = text.replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const { tokens, offsets } = markdownBlocks(source);
  const blankLine = /^[ \t]*$/;
  const lastBlockIndex = tokens.findLastIndex(
    (token) => token.type !== "space",
  );
  const lastBlock = tokens[lastBlockIndex];
  // Marked can leave trailing whitespace outside an unclosed HTML or fenced block.
  // Check that a new block after that whitespace would be parsed at the top level.
  const incompleteLastBlock =
    blankLine.test(lines.at(-1) ?? "") &&
    (lastBlock?.type === "html" ||
      (lastBlock?.type === "code" && !lastBlock.codeBlockStyle)) &&
    marked.lexer(source.slice(offsets[lastBlockIndex]) + "\n\n# Heading").at(-1)
      ?.type !== "heading";
  const headingPositions = new Map<
    Token,
    Pick<MarkdownHeading, "line" | "omitted">
  >();
  const markers: number[] = [];
  const boundaries: number[] = [];
  let lineIndex = 0;
  let lineOffset = 0;
  let omissionLine: number | undefined;
  for (const [index, token] of tokens.entries()) {
    if (token.type !== "space" && lineOffset === offsets[index]) {
      const line = lineIndex + 1;
      if (token.type === "html") {
        const comment = token.raw.trim();
        if (comment === "<!-- TOC -->") markers.push(line);
        if (comment === "<!-- omit from toc -->") omissionLine = line;
      }
      const omitted = token.type === "heading" && omissionLine === line - 1;
      // Marked treats indented text after a link definition as a continuation.
      const continuesDefinition =
        tokens[index - 1]?.type === "def" &&
        /^(?: {4}| {0,3}\t)/.test(lines[lineIndex]);
      if (!omitted && !continuesDefinition) boundaries.push(line);
      if (token.type === "heading")
        headingPositions.set(token, { line, omitted });
    }

    const end = offsets[index + 1] ?? source.length;
    let firstTrailingBlank = lineIndex;
    while (lineOffset < end) {
      const line = lines[lineIndex++];
      if (!blankLine.test(line)) firstTrailingBlank = lineIndex;
      lineOffset += line.length + 1;
    }
    if (!incompleteLastBlock || index < lastBlockIndex) {
      for (let blank = firstTrailingBlank; blank < lineIndex; blank++)
        boundaries.push(blank + 1);
    }
  }
  if (!incompleteLastBlock && lines.at(-1) === "")
    boundaries.push(lines.length);

  const headingSlug = headingSlugger();
  const headings: MarkdownHeading[] = [];
  marked.walkTokens(tokens, (token) => {
    if (!isHeading(token)) return;
    const label = headingText(token);
    const slug = headingSlug(label);
    const position = headingPositions.get(token);
    if (position)
      headings.push({ ...position, depth: token.depth, label, slug });
  });
  return { headings, markers, boundaries };
}
