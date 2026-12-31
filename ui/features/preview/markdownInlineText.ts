import { decodeHTMLStrict } from "entities";
import { Parser, TextRenderer, type Token, type Tokens } from "marked";

class InlineTextRenderer extends TextRenderer {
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

const parser = new Parser();
const renderer = new InlineTextRenderer();
renderer.parser = parser;

export function markdownInlineText(tokens: Token[]) {
  return parser.parseInline(tokens, renderer);
}
