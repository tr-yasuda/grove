import { checkWordLimits } from "./wordLimits.ts";
import {
  TableCellLimitError,
  TableParsingLimitError,
} from "./markdownTableLimit.ts";
import DOMPurify from "dompurify";
import { escapeText } from "entities";
import { Marked, Renderer, Tokenizer, type Tokens } from "marked";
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

const maxTableCells = 10_000;

// Marked pads every short row to the delimiter width before rendering.
// Bound that allocation before tokenization, including tables nested in quotes.
class BoundedTableTokenizer extends Tokenizer {
  // A lazy continuation in a blockquote can cause Marked to parse a list
  // again. Allow repeated parsing separately from the final output budget.
  private remainingWork = maxTableCells * 4;
  override table(source: string) {
    const header = this.rules.other.tableHeader.exec(source);
    if (!header || !this.rules.other.tableDelimiter.test(header[2])) return;
    const match = this.rules.block.table.exec(source);
    if (!match) return;
    const columns = match[2]
      .replace(this.rules.other.tableAlignChars, "")
      .split("|").length;
    const body = match[3] ?? "";
    const rows = this.rules.other.tableContent.test(body)
      ? body.replace(this.rules.other.tableRowBlankLine, "").split("\n").length
      : 0;
    const cells = columns * (rows + 1);
    if (cells > maxTableCells || cells > this.remainingWork) {
      // A mismatched header is a paragraph. Let Marked check escaped pipes
      // on the two header lines without expanding the body.
      if (!super.table(header[1] + "\n" + header[2])) return;
      if (cells > maxTableCells) throw new TableCellLimitError();
      throw new TableParsingLimitError("Markdown table parsing limit");
    }
    const table = super.table(source);
    if (table)
      this.remainingWork -= table.header.length * (table.rows.length + 1);
    return table;
  }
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
    const literal = escapeText(token.text);
    return "block" in token && token.block
      ? `<pre><code>${literal}</code></pre>\n`
      : literal;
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
    tokenizer: new BoundedTableTokenizer(),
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
