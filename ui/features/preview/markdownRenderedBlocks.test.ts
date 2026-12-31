// @vitest-environment jsdom
import { marked, Renderer } from "marked";
import { expect, test, vi } from "vitest";
import { renderMarkdownBlocks } from "./markdownRenderedBlocks.ts";

test("段落の数式を前後の本文と一緒に表示する", () => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  const { html } = renderMarkdownBlocks(
    "式は $x+y$ です",
    new Renderer(),
    "test",
    renderMath,
  );

  expect(renderMath.mock.calls).toEqual([["x+y", false, "$x+y$"]]);
  expect(html).toBe(
    '<p data-markdown-block="test-0">式は <span>数式</span> です</p>\n',
  );
});

test("独立した行の数式と複数行の数式を表示し、元のブロック位置を保つ", () => {
  const renderMath = vi.fn(() => "<div>数式</div>");
  const { html, collect } = renderMarkdownBlocks(
    ["本文", "  $$u+v$$", "$$", "a+b", "", "=c", "$$", "# 続き"].join("\r\n"),
    new Renderer(),
    "test",
    renderMath,
  );

  expect(renderMath.mock.calls).toEqual([
    ["u+v", true, "$$u+v$$"],
    ["a+b\n\n=c", true, "$$\na+b\n\n=c\n$$"],
  ]);
  expect(html).toBe(
    '<p data-markdown-block="test-0">本文</p>\n' +
      '<div data-markdown-block="test-1">数式</div>' +
      '<div data-markdown-block="test-2">数式</div>' +
      '<h1 data-markdown-block="test-3">続き</h1>\n',
  );
  const content = document.createElement("div");
  content.innerHTML = html;
  expect(
    collect(content).map(({ line, element }) => [line, element.tagName]),
  ).toEqual([
    [1, "P"],
    [2, "DIV"],
    [3, "DIV"],
    [8, "H1"],
  ]);
});

test("強調の途中にある数式の記号を Markdown の区切りとしない", () => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  const { html } = renderMarkdownBlocks(
    "*前 $x*y$ 後* と **前 $a**b$ 後**",
    new Renderer(),
    "test",
    renderMath,
  );

  expect(renderMath.mock.calls).toEqual([
    ["x*y", false, "$x*y$"],
    ["a**b", false, "$a**b$"],
  ]);
  expect(html).toContain(
    "<em>前 <span>数式</span> 後</em> と <strong>前 <span>数式</span> 後</strong>",
  );
});

test.each([
  "価格は $5 と $10、合計 $15。",
  "価格は $5〜$10",
  "式は $x$2",
  "前 $x <code>米ドル$</code>",
  "$$\n\n```text\n$$\n```\n\n# Heading",
  "$$\nx\n ~~~tex\n$$\n ~~~\n# Heading",
  "閉じていない $x*y*",
  "改行すると $x\ny$ を数式にしない",
  "式ではない $$$x$$$",
  "段落に挟まれた $$x$$ は文字で示す",
  String.raw`式の例は \$x$ と \$$z$`,
  String.raw`数式の実例は \$x\$`,
  "インラインコード `$x$`",
  "```md\n$y$\n$$z$$\n```",
  "    $$x$$",
  '前 <span title="$x$">本文</span> 後',
  '合計は $5。 <span title="米ドル$">本文</span>',
  "合計は $5。 `米ドル$`",
  "前 <code>$x$</code> 後",
  "合計は $5。 <code>米ドル$</code>",
  "$$\n# 閉じていない数式\n",
])("通常の Markdown の表示を保つ %j", (text) => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  const { html } = renderMarkdownBlocks(
    text,
    new Renderer(),
    "test",
    renderMath,
  );
  expect(renderMath).not.toHaveBeenCalled();
  expect(html.replace(/ data-markdown-block="test-\d+"/g, "")).toBe(
    marked.parse(text),
  );
});

test("エスケープされた内側のドルを TeX に残す", () => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  renderMarkdownBlocks(
    String.raw`式は $x+\$+1$、価格は $5`,
    new Renderer(),
    "test",
    renderMath,
  );
  expect(renderMath.mock.calls).toEqual([
    [String.raw`x+\$+1`, false, String.raw`$x+\$+1$`],
  ]);
});

test("表と数式ブロックの表示位置を元の行に合わせる", () => {
  const renderMath = vi.fn(() => "<div>数式</div>");
  const { html, collect } = renderMarkdownBlocks(
    "A | B\n--- | ---\nX | Y\n\n$$\nz\n$$\n# 次",
    new Renderer(),
    "test",
    renderMath,
  );
  const content = document.createElement("div");
  content.innerHTML = html;
  expect(
    collect(content).map(({ line, element }) => [line, element.tagName]),
  ).toEqual([
    [1, "TABLE"],
    [5, "DIV"],
    [8, "H1"],
  ]);
});

test("画像の代替テキストに数式の原文を残す", () => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  const { html } = renderMarkdownBlocks(
    "![図 $a*b$](./figure.png)",
    new Renderer(),
    "test",
    renderMath,
  );
  expect(renderMath).not.toHaveBeenCalled();
  const content = document.createElement("div");
  content.innerHTML = html;
  expect(content.querySelector("img")?.alt).toBe("図 $a*b$");
});

test("エスケープしたドルを閉じ区切りの直前に書ける", () => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  renderMarkdownBlocks(
    String.raw`通貨記号は $\$$`,
    new Renderer(),
    "test",
    renderMath,
  );
  expect(renderMath.mock.calls).toEqual([
    [String.raw`\$`, false, String.raw`$\$$`],
  ]);
});

test("数式レンダラーが指定されていない呼び出しでは既存の Markdown の表示を保つ", () => {
  const text = "式は $x+y$ です";
  const { html } = renderMarkdownBlocks(text, new Renderer(), "test");
  expect(html.replace(/ data-markdown-block="test-\d+"/g, "")).toBe(
    marked.parse(text),
  );
});

test.each([
  "> 引用\n続きの段落\n>\n> $$x$$",
  "> 引用\n> 続き\n>\n> $$x$$",
  "> 長い文章を引用するためのとても長い段落\n続き\n>\n> $$x$$",
])("引用の途中で始まる表示式を読み取る %j", (text) => {
  const renderMath = vi.fn(() => "<div>数式</div>");
  renderMarkdownBlocks(text, new Renderer(), "test", renderMath);
  expect(renderMath.mock.calls).toEqual([["x", true, "$$x$$"]]);
});

test("比較式で小なり記号の後に code という変数を書ける", () => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  renderMarkdownBlocks("$x<code + 1$", new Renderer(), "test", renderMath);
  expect(renderMath.mock.calls).toEqual([
    ["x<code + 1", false, "$x<code + 1$"],
  ]);
});

test.each([
  "価格は$5です。式は$x$です。",
  "<span>価格$5</span>。式は$x$",
  "価格は$4.99、式は$x$",
])("金額の後にある数式だけを変換する %j", (text) => {
  const renderMath = vi.fn(() => "<span>数式</span>");
  renderMarkdownBlocks(text, new Renderer(), "test", renderMath);
  expect(renderMath.mock.calls).toEqual([["x", false, "$x$"]]);
});
