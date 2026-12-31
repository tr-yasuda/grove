// @vitest-environment jsdom
import { marked, type Tokens } from "marked";
import { expect, test } from "vitest";
import { markdownLinkTarget } from "../preview/markdownLinkTarget.ts";
import { markdownImageMarkup } from "./markdownImageMarkup.ts";

function imagesIn(
  markdown: string,
): Pick<Tokens.Image, "href" | "text" | "title">[] {
  const images: Pick<Tokens.Image, "href" | "text" | "title">[] = [];
  marked.walkTokens(marked.lexer(markdown), (token) => {
    if (token.type === "image" && typeof token.href === "string")
      images.push({ href: token.href, text: token.text, title: token.title });
  });
  return images;
}

test("原稿から別のディレクトリにある画像を相対パスで参照する", () => {
  const markup = markdownImageMarkup(
    "docs/guide.md",
    "assets/diagram.png",
    "構成図",
    "補足",
  );

  const images = imagesIn(markup);
  expect(images).toMatchObject([
    { href: "../assets/diagram.png", text: "構成図", title: "補足" },
  ]);
  expect(markdownLinkTarget("docs/guide.md", images[0].href)).toEqual({
    path: "assets/diagram.png",
  });
});

test.each([
  ["docs/guide.md", "assets/共有 &amp;/図 (草稿) #1%?.PNG"],
  ["docs/guide.md", "docs/版/画像|決定.WEBP"],
  ["guide.md", "image:main.jpg"],
  ["guide.md", "docs/picture%2E.gif"],
  ["docs/sub/guide.md", "docs/絵文字🖼️.ico"],
  ["docs/assets/guide.md", "assets.JPEG"],
])("原稿 %s から画像 %s のファイル名に含まれる文字を保つ", (path, image) => {
  const images = imagesIn(markdownImageMarkup(path, image, "", ""));

  expect(images).toMatchObject([{ text: "", title: null }]);
  expect(markdownLinkTarget(path, images[0].href)).toEqual({ path: image });
});

test("表に挿入しても画像の代替テキストとタイトルの記号を保持する", () => {
  const alt =
    " *構成* _概要_ ~A~ `B` [注](https://example.test) <印> \\ &amp; | $式$ ";
  const title = " 「補足」 \"' (&amp;) \\ | <印> ";
  const markup = markdownImageMarkup(
    "docs/guide.md",
    "docs/図|表.png",
    alt,
    title,
  );
  const source = `| 画像 | 備考 |\n| --- | --- |\n| ${markup} | 別セル |`;
  const html = new DOMParser().parseFromString(
    marked.parse(source, { async: false }),
    "text/html",
  );
  const image = html.querySelector("tbody td:first-child img");

  expect(html.querySelector("tbody td:nth-child(2)")?.textContent).toBe(
    "別セル",
  );
  expect(image?.getAttribute("alt")).toBe(alt);
  expect(image?.getAttribute("title")).toBe(title);
  expect(markdownLinkTarget("docs/guide.md", imagesIn(source)[0].href)).toEqual(
    {
      path: "docs/図|表.png",
    },
  );
});

test.each([
  "",
  "/file.png",
  "C:/file.png",
  "../file.png",
  "docs/../file.png",
  "docs/./file.png",
  "docs//file.png",
  "docs/file.png/",
  "docs\\file.png",
  "docs/invalid\0.png",
  "docs/invalid\uD800.png",
  "docs/.GiT/file.png",
])("作業ツリー相対のファイルパスとして使えない %j を拒否する", (path) => {
  expect(() => markdownImageMarkup(path, "docs/valid.png", "", "")).toThrow(
    /^path$/,
  );
  expect(() => markdownImageMarkup("docs/guide.md", path, "", "")).toThrow(
    /^path$/,
  );
});

test("プレビューが対応していない形式を挿入しない", () => {
  expect(() =>
    markdownImageMarkup("guide.md", "assets/vector.svg", "", ""),
  ).toThrow(/^path$/);
});

test.each(["\n", "\r", "\u2028", "\u2029", "\t", "\0", "\uD800"])(
  "代替テキストとタイトルに使えない文字 %j を項目別に報告する",
  (character) => {
    const text = `前${character}後`;
    expect(() =>
      markdownImageMarkup("guide.md", "picture.png", text, ""),
    ).toThrow(/^alt$/);
    expect(() =>
      markdownImageMarkup("guide.md", "picture.png", "", text),
    ).toThrow(/^title$/);
  },
);
