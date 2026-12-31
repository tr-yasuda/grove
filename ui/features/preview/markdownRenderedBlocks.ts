import { Parser, type Renderer, type Token } from "marked";
import { markdownBlocks } from "./markdownBlocks.ts";
import { isMarkdownMath, mathTokenSource } from "./markdownMathTokens.ts";

export type MarkdownBlock = { line: number; element: HTMLElement };

export function renderMarkdownBlocks(
  text: string,
  renderer: Renderer,
  marker: string,
  renderMath?: (tex: string, display: boolean, raw: string) => string,
) {
  const source = text.replace(/\r\n?/g, "\n");
  const { tokens, offsets } = markdownBlocks(source, renderMath !== undefined);
  const lines = new Map<Token, number>();
  let line = 1;
  let nextNewline = source.indexOf("\n");
  for (const [index, token] of tokens.entries()) {
    while (nextNewline !== -1 && nextNewline < offsets[index]) {
      line++;
      nextNewline = source.indexOf("\n", nextNewline + 1);
    }
    lines.set(token, line);
  }

  const markedLines = new Map<string, number>();
  const track =
    <T extends Token>(render: (token: T) => string) =>
    (token: T) => {
      const html = render(token);
      const line = lines.get(token);
      if (line === undefined) return html;
      const id = `${marker}-${markedLines.size}`;
      markedLines.set(id, line);
      return html.replace(/^<[a-z][a-z\d]*/i, `$& data-markdown-block="${id}"`);
    };
  if (renderMath) {
    const renderCodeOrMath =
      <T extends Token>(render: (token: T) => string) =>
      (token: T) => {
        if (!isMarkdownMath(token)) return render(token);
        const { tex, display, raw } = mathTokenSource(token);
        return renderMath(tex, display, raw);
      };
    renderer.code = renderCodeOrMath(renderer.code.bind(renderer));
    renderer.codespan = renderCodeOrMath(renderer.codespan.bind(renderer));
  }
  renderer.blockquote = track(renderer.blockquote.bind(renderer));
  renderer.code = track(renderer.code.bind(renderer));
  renderer.heading = track(renderer.heading.bind(renderer));
  renderer.hr = track(renderer.hr.bind(renderer));
  renderer.list = track(renderer.list.bind(renderer));
  renderer.paragraph = track(renderer.paragraph.bind(renderer));
  renderer.table = track(renderer.table.bind(renderer));

  return {
    html: Parser.parse(tokens, { renderer }),
    collect(content: HTMLElement): MarkdownBlock[] {
      // Raw HTML can include data attributes; only the markers from this render identify blocks.
      const blocks: MarkdownBlock[] = [];
      for (const element of content.querySelectorAll<HTMLElement>(
        "[data-markdown-block]",
      )) {
        const line = markedLines.get(element.dataset.markdownBlock ?? "");
        element.removeAttribute("data-markdown-block");
        if (line !== undefined && !element.closest("[hidden]"))
          blocks.push({ line, element });
      }
      return blocks;
    },
  };
}
