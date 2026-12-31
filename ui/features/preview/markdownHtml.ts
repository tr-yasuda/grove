import { checkWordLimits } from "./wordLimits.ts";
import {
  BoundedTableTokenizer,
  maxTableCells,
} from "./markdownTableTokenizer.ts";
import { TableCellLimitError } from "./markdownTableLimit.ts";
import DOMPurify from "dompurify";
import { escapeText } from "entities";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { Lexer, Marked, Renderer, type Token, type Tokens } from "marked";
import { isMarkdownMath, markdownMathExtension } from "./markdownMathTokens.ts";
import { savedLocale } from "../../shared/ja.ts";

const documentStyles = `
:root { color-scheme: light dark; }
body {
  margin: 0;
  color: CanvasText;
  background: Canvas;
  font: 1rem/1.6 system-ui, sans-serif;
}
main {
  box-sizing: border-box;
  max-width: 80ch;
  padding: clamp(1rem, 4vw, 2.5rem);
  margin-inline: auto;
  overflow-wrap: anywhere;
}
h1, h2, h3, h4, h5, h6 { line-height: 1.25; }
blockquote {
  margin-inline: 0;
  border-inline-start: 3px solid GrayText;
  padding-inline-start: 1rem;
}
.table-scroll,
pre { overflow-x: auto; }
.table-scroll { margin-block: 1em; }
pre {
  padding: .75rem;
  border: 1px solid GrayText;
  border-radius: .35rem;
  tab-size: 4;
}
code { font-family: ui-monospace, monospace; }
table { border-collapse: collapse; }
th, td {
  padding: .35em .6em;
  border: 1px solid GrayText;
}
.align-left { text-align: left; }
.align-center { text-align: center; }
.align-right { text-align: right; }
@media print {
  :root { color-scheme: light; }
  main { max-width: none; padding: 0; }
  .table-scroll, pre { overflow: visible; }
  pre { white-space: pre-wrap; }
  table:not(:has(th:nth-child(n+9))) { table-layout: fixed; width: 100%; }
  th, td { padding: .3em; }
  h1, h2, h3, h4, h5, h6, .band { break-after: avoid; }
  tr { break-inside: avoid; }
}
`;

function protectExamples(token: Token): string {
  if (token.type === "codespan" || token.type === "escape")
    return token.raw.replaceAll("<", " ");
  if (!("tokens" in token) || !token.tokens?.length) return token.raw;
  const content = token.tokens.map((child: Token) => child.raw).join("");
  const index = token.raw.indexOf(content);
  if (index < 0) return token.raw;
  return (
    token.raw.slice(0, index) +
    token.tokens.map(protectExamples).join("") +
    token.raw.slice(index + content.length)
  );
}

// Marked includes trailing text and tags on the closing line in one HTML block.
// Keep source spelling and attributes intact, removing only complete comments.
function commentRanges(source: string) {
  const input = /[\\`]/.test(source)
    ? Lexer.lexInline(source).map(protectExamples).join("")
    : source;
  const tree = parseFragment(input, { sourceCodeLocationInfo: true });
  const ranges: { startOffset: number; endOffset: number }[] = [];
  const pending: DefaultTreeAdapterTypes.ChildNode[] = [...tree.childNodes];
  for (const node of pending) {
    if ("childNodes" in node) {
      if (!["code", "pre", "kbd"].includes(node.tagName)) {
        for (const child of node.childNodes) pending.push(child);
      }
    } else if (node.nodeName === "#comment" && node.sourceCodeLocation) {
      const location = node.sourceCodeLocation;
      const raw = source.slice(location.startOffset, location.endOffset);
      if (raw.startsWith("<!--")) ranges.push(location);
    }
  }
  return ranges.sort((a, b) => a.startOffset - b.startOffset);
}

function isClosedComment(raw: string) {
  return raw.endsWith("-->") || raw === "<!-->" || raw === "<!--->";
}

class ExportTokenizer extends BoundedTableTokenizer {
  override html(source: string) {
    const block = super.html(source);
    if (!block || !/^ {0,3}<!--/.test(block.raw)) return block;
    // Marked stops at the first closing line even when a second comment starts there.
    let chunk = block.raw;
    let length = chunk.length;
    while (
      length < source.length &&
      chunk.lastIndexOf("<!--") > chunk.lastIndexOf("-->")
    ) {
      const last = commentRanges(chunk).at(-1);
      if (
        !last ||
        isClosedComment(chunk.slice(last.startOffset, last.endOffset))
      )
        break;
      const start = length - chunk.length + last.startOffset;
      const continuation = super.html(source.slice(start));
      if (!continuation || start + continuation.raw.length <= length) break;
      chunk = continuation.raw;
      length = start + chunk.length;
    }
    const raw = source.slice(0, length);
    return { ...block, raw, text: raw };
  }
}

function withoutComments(source: string) {
  let offset = 0;
  const kept: string[] = [];
  for (const { startOffset, endOffset } of commentRanges(source)) {
    if (!isClosedComment(source.slice(startOffset, endOffset))) continue;
    kept.push(source.slice(offset, startOffset));
    offset = endOffset;
  }
  return kept.join("") + source.slice(offset);
}

// On A4, eight columns leave space for several full-width characters per cell.
const columnsPerBand = 8;
class MarkdownHtmlRenderer extends Renderer {
  private readonly print: boolean;
  constructor(print: boolean) {
    super();
    this.print = print;
  }

  override codespan(token: Tokens.Codespan): string {
    if (isMarkdownMath(token)) return `<code>${escapeText(token.text)}</code>`;
    return super.codespan(token);
  }

  override html(token: Tokens.HTML | Tokens.Tag): string {
    if (!token.block) {
      return token.raw.startsWith("<!--") &&
        "inRawBlock" in token &&
        !token.inRawBlock
        ? ""
        : escapeText(token.text);
    }

    const text = /^ {0,3}<!--/.test(token.text)
      ? withoutComments(token.text)
      : token.text;
    if (!text.trim()) return "";
    return `<pre><code>${escapeText(text)}</code></pre>\n`;
  }

  override text(token: Tokens.Text | Tokens.Escape): string {
    // Marked does not escape text inside inline raw HTML tags. Escape it when showing the tags literally.
    return "escaped" in token && token.escaped
      ? escapeText(token.text)
      : super.text(token);
  }

  override link({ autolink, text, tokens }: Tokens.Link): string {
    return autolink ? escapeText(text) : this.parser.parseInline(tokens);
  }

  override image({ tokens }: Tokens.Image): string {
    return this.parser.parseInline(tokens);
  }

  override tablecell({ align, header, tokens }: Tokens.TableCell): string {
    const tag = header ? "th" : "td";
    const alignment = align ? ` class="align-${align}"` : "";
    return `<${tag}${alignment}>${this.parser.parseInline(tokens)}</${tag}>\n`;
  }

  private remainingCells = maxTableCells;
  override table(token: Tokens.Table): string {
    this.remainingCells -= token.header.length * (token.rows.length + 1);
    if (this.remainingCells < 0) throw new TableCellLimitError();
    if (this.print && token.header.length > columnsPerBand) {
      const bands: string[] = [];
      for (
        let start = 0;
        start < token.header.length;
        start += columnsPerBand
      ) {
        const end = Math.min(start + columnsPerBand, token.header.length);
        const label =
          savedLocale() === "ja"
            ? `列 ${start + 1}–${end}`
            : `Columns ${start + 1}–${end}`;
        bands.push(
          `<p class="band">${label}</p>`,
          super.table({
            ...token,
            header: token.header.slice(start, end),
            align: token.align.slice(start, end),
            rows: token.rows.map((row) => row.slice(start, end)),
          }),
        );
      }
      return bands.join("\n");
    }
    return `<div class="table-scroll">${super.table(token)}</div>\n`;
  }
}

function markdownBody(text: string, format: "html" | "docx" | "pdf") {
  const word = format === "docx";
  const markdown = new Marked();
  if (text.includes("$")) markdown.use(markdownMathExtension());
  const rendered = markdown.parse(text, {
    async: false,
    renderer: new MarkdownHtmlRenderer(format === "pdf"),
    tokenizer: new ExportTokenizer(),
  });
  if (word) checkWordLimits(rendered);
  const body = DOMPurify.sanitize(rendered, {
    RETURN_DOM: true,
    ALLOWED_TAGS: [
      "blockquote",
      "br",
      "code",
      "del",
      "div",
      "em",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "input",
      "li",
      "ol",
      "p",
      "pre",
      "strong",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
      "ul",
    ],
    ALLOWED_ATTR: ["checked", "class", "disabled", "start", "type"],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  });
  if (!body) throw Error("Markdown の本文を変換できませんでした。");
  return body;
}

// Word assigns the parent number to the first child if the item starts with a
// nested list. An empty quote can precede that list without providing a paragraph.
export function markdownWordBody(text: string) {
  const body = markdownBody(text, "docx");
  for (const item of body.querySelectorAll("li")) {
    const walker = body.ownerDocument.createTreeWalker(
      item,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (
        node.nodeType === Node.TEXT_NODE &&
        !/[^ \t\r\n\f]/.test(node.textContent ?? "")
      )
        continue;
      if (
        ["BLOCKQUOTE", "DIV", "EM", "STRONG", "DEL", "CODE"].includes(
          node.nodeName,
        )
      )
        continue;
      if (["OL", "UL", "TABLE"].includes(node.nodeName))
        item.prepend(body.ownerDocument.createElement("p"));
      break;
    }
  }
  return body.innerHTML;
}

export function markdownHtml(
  text: string,
  title: string,
  format: "html" | "pdf" = "html",
): string {
  const content = markdownBody(text, format).innerHTML;
  return `<!doctype html>
<html lang="${savedLocale()}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'">
<title>${escapeText(title)}</title>
<style>${documentStyles}</style>
</head>
<body>
<main>${content}</main>
</body>
</html>
`;
}
