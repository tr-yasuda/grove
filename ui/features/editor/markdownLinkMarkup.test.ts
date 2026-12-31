import { marked, type Tokens } from "marked";
import { parseFragment } from "parse5";
import { expect, test } from "vitest";
import {
  markdownLinkMarkup,
  matchesMarkdownLinkTarget,
} from "./markdownLinkMarkup.ts";

test("選択した Markdown の強調を保ったまま相対ファイルへのリンクにする", () => {
  const markup = markdownLinkMarkup("**案内**", "./guide.md", "");
  expect(markup).toBe("[**案内**](./guide.md)");
  expect(marked.parseInline(markup)).toBe(
    '<a href="./guide.md"><strong>案内</strong></a>',
  );
});

test("相対ファイル名の空白と括弧を扱い、既存のパーセント表記を保つ", () => {
  const markup = markdownLinkMarkup(
    "案内",
    "../共有/初版 (案内)%20版.md#導入",
    "",
  );
  expect(marked.parseInline(markup)).toBe(
    '<a href="../%E5%85%B1%E6%9C%89/%E5%88%9D%E7%89%88%20(%E6%A1%88%E5%86%85)%20%E7%89%88.md#%E5%B0%8E%E5%85%A5">案内</a>',
  );
});

test("クエリの実体参照に見える文字列と IPv6 の角括弧をリンク先に保つ", () => {
  const destination = "https://[::1]/api?trace=1&copy;%20";
  const markup = markdownLinkMarkup("確認", destination, "");
  expect(
    parseFragment(marked.parseInline(markup, { async: false })).childNodes,
  ).toMatchObject([
    {
      nodeName: "a",
      attrs: [{ name: "href", value: destination }],
    },
  ]);
});

test("表のリンク先とタイトルの縦棒を保ち、隣のセルを残す", () => {
  const destination = "https://example.test/?format=a|b";
  const title = '引用符 "a|b" と C:\\| と &copy;';
  const html = marked.parse(
    `| A | B |\n| --- | --- |\n| ${markdownLinkMarkup("x\\|y", destination, title)} | 隣 |`,
    { async: false },
  );
  expect(html).toContain("</a></td>\n<td>隣</td>");
  const link = parseFragment(html).childNodes.flatMap(
    function children(node): unknown[] {
      if (node.nodeName === "a") return [node];
      return "childNodes" in node ? node.childNodes.flatMap(children) : [];
    },
  );
  expect(link).toMatchObject([
    {
      attrs: [
        { name: "href", value: destination },
        { name: "title", value: title },
      ],
      childNodes: [{ value: "x|y" }],
    },
  ]);
});

test.each([
  ["#導入", "#%E5%B0%8E%E5%85%A5"],
  ["http://example.test/docs", "http://example.test/docs"],
  [
    "mailto:guide@example.test?subject=%E5%B0%8E%E5%85%A5",
    "mailto:guide@example.test?subject=%E5%B0%8E%E5%85%A5",
  ],
  ["./a(b.md", "./a(b.md"],
  ["./<guide>.md", "./%3Cguide%3E.md"],
  ["./a%23b.md", "./a%23b.md"],
])("リンク先 %s をそのままの意味で読み取れる", (destination, href) => {
  expect(marked.parseInline(markdownLinkMarkup("案内", destination, ""))).toBe(
    `<a href="${href}">案内</a>`,
  );
});

test.each(["", "  "])("空のリンクラベル %j は拒否する", (label) => {
  expect(() => markdownLinkMarkup(label, "./guide.md", "")).toThrow("label");
});

test.each([
  "",
  " ",
  "#",
  "javascript:alert(1)",
  "file:///tmp/guide.md",
  "//example.test/guide.md",
  "/guide.md",
  "C:/guide.md",
  "https:/example.test/guide.md",
  "https://",
  "https://[",
  "https://example.test ",
  "https://example.test:80 ",
  "mailto:",
  "folder/",
  "folder//guide.md",
  "folder/..",
  "guide.md?mode=read",
  "folder/.git/config",
  "folder/%2eGiT/config",
  "%68ttps%3Aexample.test",
  "folder%2Fguide.md",
  "guide%5Cintro.md",
  "guide\\intro.md",
  "https://example.test/a\\(b)",
  "mailto:user\\name@example.test",
  "guide%.md",
  "guide%00.md",
  "guide\t.md",
  "guide.md#head%0Aing",
])("扱えないリンク先 %j は拒否する", (destination) => {
  expect(() => markdownLinkMarkup("案内", destination, "")).toThrow(
    "destination",
  );
});

test("タイトルに改行や制御文字があれば拒否する", () => {
  for (const title of ["改\n行", "制御\0文字"]) {
    expect(() => markdownLinkMarkup("案内", "./guide.md", title)).toThrow(
      "title",
    );
  }
});

test("解析したリンクの行き先とタイトルが入力と一致するか判定する", () => {
  const actual = marked.Lexer.lexInline(
    '[案内](./読む%20場所/案内&amp;copy;.md#導入 "A&#124;B &amp;copy;")',
  ).find((token): token is Tokens.Link => token.type === "link");
  if (!actual) throw Error("リンクを読み取れませんでした");
  const destination = "./読む 場所/案内&copy;.md#導入";
  const title = "A|B &copy;";
  expect(matchesMarkdownLinkTarget(actual, destination, title)).toBe(true);
  expect(
    matchesMarkdownLinkTarget(actual, "./読む場所/案内.md#導入", title),
  ).toBe(false);
  expect(matchesMarkdownLinkTarget(actual, destination, "A|B ©")).toBe(false);
});

test("山括弧だけで囲まれたファイル名の山括弧を保つ", () => {
  expect(marked.parseInline(markdownLinkMarkup("案内", "<guide>", ""))).toBe(
    '<a href="%3Cguide%3E">案内</a>',
  );
});
