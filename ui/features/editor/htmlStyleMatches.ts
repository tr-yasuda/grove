import { cssClassSelectors } from "./cssClassSelectors.ts";
import { htmlStyleDocument } from "./htmlStyleDocument.ts";
import { textVersion } from "./textVersion.ts";

const MAX_DOCUMENT_CODE_UNITS = 512 * 1024;
const MAX_STYLESHEET_BYTES = 512 * 1024;
const MAX_TOTAL_STYLESHEET_BYTES = 2 * 1024 * 1024;
const MAX_LINKED_STYLESHEETS = 16;
const MAX_MATCHES = 100;

export type StylesheetMatch = {
  path: string;
  line: number;
  column: number;
  selector: string;
  version?: string;
};

export type HtmlStyleMatches =
  | { kind: "noClass" | "large" }
  | {
      kind: "matches";
      className: string;
      matches: StylesheetMatch[];
      partial: boolean;
    };

function positionsInSourceOrder(source: string) {
  let scanned = source.startsWith("\uFEFF") ? 1 : 0;
  let lineStart = scanned;
  let line = 1;
  return (offset: number) => {
    while (scanned < offset) {
      const character = source.charCodeAt(scanned++);
      if (character === 13 && source.charCodeAt(scanned) === 10) scanned++;
      if (character === 13 || character === 10) {
        line++;
        lineStart = scanned;
      }
    }
    return { line, column: offset - lineStart + 1 };
  };
}

export async function findHtmlStyleMatches(
  html: string,
  path: string,
  cursor: number,
  readStylesheet: (path: string, maxBytes: number) => Promise<string>,
  signal?: AbortSignal,
): Promise<HtmlStyleMatches> {
  if (html.length > MAX_DOCUMENT_CODE_UNITS) return { kind: "large" };
  const document = htmlStyleDocument(html, path, cursor);
  if (!document) return { kind: "noClass" };

  const { className } = document;
  const matches: StylesheetMatch[] = [];
  let partial =
    document.partial || document.paths.length > MAX_LINKED_STYLESHEETS;
  const htmlPosition = positionsInSourceOrder(html);
  for (const style of document.styles.toSorted(
    (left, right) => left.offset - right.offset,
  )) {
    const found = cssClassSelectors(
      style.text,
      className,
      MAX_MATCHES - matches.length,
    );
    partial ||= found.partial;
    for (const match of found.matches)
      matches.push({
        path,
        ...htmlPosition(style.offset + match.offset),
        selector: match.selector,
      });
  }
  let remainingBytes = MAX_TOTAL_STYLESHEET_BYTES;
  const encoder = new TextEncoder();
  for (const stylesheet of document.paths.slice(0, MAX_LINKED_STYLESHEETS)) {
    signal?.throwIfAborted();
    if (matches.length === MAX_MATCHES || remainingBytes === 0) {
      partial = true;
      break;
    }

    const maxBytes = Math.min(MAX_STYLESHEET_BYTES, remainingBytes);
    let css: string;
    try {
      css = await readStylesheet(stylesheet, maxBytes);
    } catch {
      partial = true;
      continue;
    }
    signal?.throwIfAborted();
    const bytes = encoder.encode(css).length;
    if (bytes > maxBytes) {
      partial = true;
      continue;
    }
    remainingBytes -= bytes;

    const found = cssClassSelectors(
      css,
      className,
      MAX_MATCHES - matches.length,
    );
    partial ||= found.partial;
    if (!found.matches.length) continue;
    const version = await textVersion(css);
    signal?.throwIfAborted();
    const cssPosition = positionsInSourceOrder(css);
    for (const match of found.matches)
      matches.push({
        path: stylesheet,
        ...cssPosition(match.offset),
        selector: match.selector,
        version,
      });
  }

  return { kind: "matches", className, matches, partial };
}
