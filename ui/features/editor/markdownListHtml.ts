import { Parser, Renderer, walkTokens, type Token } from "marked";
import {
  defaultTreeAdapter,
  parseFragment,
  serialize,
  serializeOuter,
} from "parse5";
function hasRawHtml(tokens: Token[]) {
  let found = false;
  walkTokens(tokens, (token) => {
    if (token.type === "html") found = true;
  });
  return found;
}

// 行を分けても要素が次の項目へ続かない、行内で閉じた装飾だけを受け付ける。
function checkInlineHtml(selected: Token) {
  const open: string[] = [];
  walkTokens([selected], (token) => {
    if (token.type !== "html") {
      if (open.length && (token.type === "br" || token.raw.includes("\n")))
        throw Error("html");
      return;
    }
    const tag = token.raw;
    if (tag.includes("\n")) throw Error("html");
    if (
      /^<br\s*\/?>$/i.test(tag) ||
      (tag.startsWith("<!--") && tag.endsWith("-->"))
    )
      return;
    const match = /^<(\/?)(em|strong|b|i|u|s|del|ins|sub|sup|kbd|mark)>$/i.exec(
      tag,
    );
    if (!match) throw Error("html");
    const name = match[2].toLowerCase();
    if (!match[1]) open.push(name);
    else if (open.pop() !== name) throw Error("html");
  });
  if (open.length) throw Error("html");
}

function htmlOutsideListConversion(tokens: Token[], selected: Token) {
  const marker = crypto.randomUUID();
  const renderer = new Renderer();
  const renderParagraph = renderer.paragraph.bind(renderer);
  const renderList = renderer.list.bind(renderer);
  function mark(token: Token, output: string) {
    return token === selected
      ? output.replace(/^<(p|ol|ul)\b/, `<$1 data-grove-list="${marker}"`)
      : output;
  }
  renderer.paragraph = (token) => mark(token, renderParagraph(token));
  renderer.list = (token) => mark(token, renderList(token));
  const document = parseFragment(Parser.parse(tokens, { renderer }));
  const selectedIndex = document.childNodes.findIndex(
    (node) =>
      defaultTreeAdapter.isElementNode(node) &&
      node.attrs.some(
        (attribute) =>
          attribute.name === "data-grove-list" && attribute.value === marker,
      ),
  );
  if (selectedIndex === -1) throw Error("html");
  const [actual] = document.childNodes.splice(selectedIndex, 1);
  const [isolated] = parseFragment(
    Parser.parse([selected], { renderer }),
  ).childNodes;
  if (!isolated || serializeOuter(actual) !== serializeOuter(isolated))
    throw Error("html");
  return serialize(document);
}

export function ensureListHtmlStructure(
  source: string,
  before: Token[],
  selected: Token,
  after: Token[],
  list: Token,
) {
  // HTML の開始タグと終了タグが別の段落にあると、選択外の表示も変わり得る。
  if (source.includes("<") && hasRawHtml(before)) {
    checkInlineHtml(selected);
    if (
      htmlOutsideListConversion(before, selected) !==
      htmlOutsideListConversion(after, list)
    )
      throw Error("html");
  }
}
