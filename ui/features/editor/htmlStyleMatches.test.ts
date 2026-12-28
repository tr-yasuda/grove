import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { cssClassSelectors } from "./cssClassSelectors.ts";
import { htmlStyleDocument } from "./htmlStyleDocument.ts";
import { findHtmlStyleMatches } from "./htmlStyleMatches.ts";

it("文字参照と HTML の空白だけでクラスを区切り、リンクを最初の base に従って解決する", () => {
  const source = `<!doctype html>
<base target="_blank"><base href="/public/sub/"><base href="https://outside.example/">
<link REL="alternate StyleSheet" href="../%E6%9D%BE.css?rev=2&amp;x=3#head">
<link href="../%E6%9D%BE.css" rel="stylesheet" type="TEXT/CSS">
<link href="/main.css" rel="stylesheet">
<link href="./bad%2fpath.css" rel="stylesheet">
<link href="./bad%zz.css" rel="stylesheet">
<link href="/.git/config" rel="stylesheet">
<link href="https://grove-worktree.invalid/no.css" rel="stylesheet">
<link href="//outside.example/no.css" rel="stylesheet">
<link href="foo\\bar.css" rel="stylesheet">
<link href="screen.css" rel="icon">
<link href="skip.css" rel="stylesheet" type="text/plain">
<script>const html = '<link rel="stylesheet" href="script.css">'</script>
<template><link rel="stylesheet" href="template.css"></template>
<style type="text/plain">.x {}</style>
<style>
.card\\:active { color: green }
</style>
<p ClAsS = 'first&#32;card&#58;active&nbsp;sale'>商品</p>`;
  expect(
    htmlStyleDocument(source, "pages/index.html", source.indexOf("&#58") + 2),
  ).toEqual({
    className: "card:active\u00a0sale",
    paths: ["public/松.css", "main.css"],
    partial: false,
    styles: [
      {
        offset: source.indexOf("<style>") + "<style>".length,
        text: "\n.card\\:active { color: green }\n",
      },
    ],
  });
  expect(
    htmlStyleDocument(source, "pages/index.html", source.indexOf("&#32") + 2),
  ).toBeUndefined();
});

it("外部 base ではルート相対リンクも除外し、未展開のテンプレートやコメントに移動しない", () => {
  const source = `<base href="//outside.example/">
<link href="/main.css" rel="stylesheet">
<link href="theme.css" rel="stylesheet">
<svg><link href="foreign.css" rel="stylesheet"></link></svg>
<!-- <p class="comment"> -->
<template><p class="template"></p></template>
<p class=original></p>
<p class="original"></p>`;
  expect(
    htmlStyleDocument(source, "index.html", source.indexOf("original")),
  ).toEqual({
    className: "original",
    styles: [],
    paths: [],
    partial: false,
  });
  for (const text of ['class="comment', 'class="template', 'href="/main'])
    expect(
      htmlStyleDocument(source, "index.html", source.indexOf(text) + 8),
    ).toBeUndefined();
});

it("クラスセレクターの記法だけを照合し、CSS のエスケープを解釈した名前を使う", () => {
  const css = String.raw`/* .order:hover */
.order-extra, .Order, [data-text=".order"] { content: ".order"; }
@supports selector(.order) {
  @media (min-width: 2px) {
    div:is(.\6f rder, .ignored), .order > span { color: green; }
  }
}
@keyframes reveal {
  from { opacity: 0; }
  to { opacity: 1; }
}
`;
  expect(cssClassSelectors(css, "order", 2)).toEqual({
    matches: [
      {
        offset: css.indexOf(String.raw`.\6f rder`),
        selector: String.raw`div:is(.\6f rder, .ignored)`,
      },
      { offset: css.indexOf(".order >"), selector: ".order > span" },
    ],
    partial: false,
  });
  expect(cssClassSelectors(css, "order", 1)).toEqual({
    matches: [
      {
        offset: css.indexOf(String.raw`.\6f rder`),
        selector: String.raw`div:is(.\6f rder, .ignored)`,
      },
    ],
    partial: true,
  });
});

it("欠落したリンクの後も照合を続け、CSS の BOM と改行を考慮してセレクターの位置と版を返す", async () => {
  const html = `<link rel="stylesheet" href="./missing.css">
<link rel="stylesheet" href="./present.css">
<link rel="stylesheet" href="./other.css">
<style>.sale {}</style>
<p class="sale">商品</p>`;
  const css = "\uFEFF/* 表示 */\r\narticle > .sale { color: green }\r";
  const read = vi
    .fn<(path: string) => Promise<string>>()
    .mockRejectedValueOnce(Error("ファイルが見つかりません"))
    .mockResolvedValueOnce(css)
    .mockResolvedValueOnce(".other {}");
  expect(
    await findHtmlStyleMatches(
      html,
      "order.html",
      html.indexOf('class="sale') + 8,
      read,
      new AbortController().signal,
    ),
  ).toEqual({
    kind: "matches",
    className: "sale",
    matches: [
      { path: "order.html", line: 4, column: 8, selector: ".sale" },
      {
        path: "present.css",
        line: 2,
        column: 11,
        selector: "article > .sale",
        version: createHash("sha256").update(css).digest("hex"),
      },
    ],
    partial: true,
  });
  expect(read.mock.calls).toEqual([
    ["missing.css", 512 * 1024],
    ["present.css", 512 * 1024],
    ["other.css", 512 * 1024],
  ]);
});

it("読み込みを待つ間に中断されたら次の CSS を読まない", async () => {
  const controller = new AbortController();
  const html = `<link rel="stylesheet" href="first.css">
<link rel="stylesheet" href="second.css">
<p class="sale">商品</p>`;
  const read = vi.fn(async (_path: string) => {
    controller.abort();
    return ".sale {}";
  });
  await expect(
    findHtmlStyleMatches(
      html,
      "order.html",
      html.indexOf('class="sale') + 8,
      read,
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(read.mock.calls).toEqual([["first.css", 512 * 1024]]);
});

it("HTML と CSS の解析上限で途中までの候補を区別する", async () => {
  const limit = 512 * 1024;
  const html = `<link rel="stylesheet" href="large.css">
<link rel="stylesheet" href="small.css">
<p class="sale">商品</p>`;
  const read = vi
    .fn<(path: string) => Promise<string>>()
    .mockResolvedValueOnce(`.sale {} /* ${"色".repeat(180_000)} */`)
    .mockResolvedValueOnce(".sale {}");
  const signal = new AbortController().signal;
  await expect(
    findHtmlStyleMatches(html.padEnd(limit + 1), "order.html", 0, read, signal),
  ).resolves.toEqual({ kind: "large" });
  await expect(
    findHtmlStyleMatches(html, "order.html", 1, read, signal),
  ).resolves.toEqual({ kind: "noClass" });
  expect(read).not.toHaveBeenCalled();
  await expect(
    findHtmlStyleMatches(
      html,
      "order.html",
      html.indexOf('class="sale') + 8,
      read,
      signal,
    ),
  ).resolves.toMatchObject({
    kind: "matches",
    partial: true,
    matches: [{ path: "small.css", line: 1, column: 1, selector: ".sale" }],
  });
});

it("外部 CSS の先頭行では BOM を列に数えず、CSS を解析できない箇所があっても見つかった位置は返す", async () => {
  const html = `<link rel="stylesheet" href="good.css">
<link rel="stylesheet" href="needs-edit.css">
<p class="sale">商品</p>`;
  const read = vi
    .fn<(path: string) => Promise<string>>()
    .mockResolvedValueOnce("\uFEFF.sale {}")
    .mockResolvedValueOnce(".sale {} ? { }");
  await expect(
    findHtmlStyleMatches(
      html,
      "order.html",
      html.indexOf('class="sale') + 8,
      read,
      new AbortController().signal,
    ),
  ).resolves.toMatchObject({
    kind: "matches",
    partial: true,
    matches: [
      { path: "good.css", line: 1, column: 1, selector: ".sale" },
      { path: "needs-edit.css", line: 1, column: 1, selector: ".sale" },
    ],
  });
});

it("候補上限に達した後は未検索の CSS を残し、表示件数を超えない", async () => {
  const html = `<link rel="stylesheet" href="other.css">
<style>${".sale {}\n".repeat(100)}</style>
<p class="sale">商品</p>`;
  const read = vi.fn();
  const result = await findHtmlStyleMatches(
    html,
    "order.html",
    html.indexOf('class="sale') + 8,
    read,
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    kind: "matches",
    partial: true,
    matches: Array.from({ length: 100 }, (_, index) => ({
      path: "order.html",
      line: index + 2,
      column: index === 0 ? 8 : 1,
      selector: ".sale",
    })),
  });
  expect(read).not.toHaveBeenCalled();
});

it("CSS の検索件数と合計容量を超えた場合は取得できた候補を表示する", async () => {
  const paths = Array.from({ length: 18 }, (_, index) => `${index}.css`);
  const source =
    paths.map((path) => `<link rel="stylesheet" href="${path}">`).join("\n") +
    '\n<p class="sale">商品</p>';
  const longCss = ".sale {}".padEnd(512 * 1024);
  const read = vi.fn(async () => longCss);
  const result = await findHtmlStyleMatches(
    source,
    "order.html",
    source.indexOf('class="sale') + 8,
    read,
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    kind: "matches",
    partial: true,
    matches: paths
      .slice(0, 4)
      .map((path) => ({ path, line: 1, column: 1, selector: ".sale" })),
  });
  expect(read.mock.calls).toEqual(
    paths.slice(0, 4).map((path) => [path, 512 * 1024]),
  );
  const readSmall = vi.fn(async () => ".sale {}");
  const limited = await findHtmlStyleMatches(
    source,
    "order.html",
    source.indexOf('class="sale') + 8,
    readSmall,
  );
  expect(limited).toMatchObject({
    kind: "matches",
    partial: true,
    matches: paths.slice(0, 16).map((path) => ({ path })),
  });
  expect(readSmall.mock.calls).toEqual(
    paths.slice(0, 16).map((path) => [path, 512 * 1024]),
  );
});

it("同じ CSS の複数のセレクターを周辺の条件で区別し、長い候補もクラスの位置を表示する", () => {
  const long = `${"nav > ".repeat(70)}.sale:hover${" > span".repeat(70)}`;
  const css = `main .sale, footer .sale, ${long} {}`;
  const { matches } = cssClassSelectors(css, "sale", 10);
  expect(matches.slice(0, 2)).toEqual([
    { offset: 5, selector: "main .sale" },
    { offset: 19, selector: "footer .sale" },
  ]);
  expect(matches[2]).toMatchObject({
    offset: css.lastIndexOf(".sale"),
    selector: expect.stringMatching(/^….+\.sale:hover.+…$/),
  });
  expect(matches[2]?.selector.length).toBeLessThanOrEqual(142);
});

it.each(["javascript:example", "data:text/html,ignored", "https://[invalid"])(
  "base の指定 %s を使えないときは HTML の場所を使う",
  (base) => {
    const source = `<base href="${base}">
<link rel=stylesheet href=theme.css>
<p class=sale>`;
    expect(
      htmlStyleDocument(source, "pages/order.html", source.indexOf("sale"))
        ?.paths,
    ).toEqual(["pages/theme.css"]);
  },
);

it.each([
  "vbscript:themes",
  "custom+scheme:themes",
  "blob:https://grove-worktree.invalid/id",
  "https:themes/",
])("base の指定 %s をローカルのスタイルに結び付けない", (base) => {
  const source = `<base href="${base}">
<link rel=stylesheet href=theme.css>
<link rel=stylesheet href=/theme.css>
<p class=sale>`;
  expect(
    htmlStyleDocument(source, "pages/order.html", source.indexOf("sale"))
      ?.paths,
  ).toEqual([]);
});

it("スタイルのリンクはスキーム付き URL を除外し、ローカルの相対パスを読む", async () => {
  const source = `<link rel=stylesheet href="VbScr&#9;ipt:theme.css">
<link rel=stylesheet href="javascript:theme.css">
<link rel=stylesheet href="data:text/css,example">
<link rel=stylesheet href="https:theme.css">
<link rel=stylesheet href="//grove-worktree.invalid/theme.css">
<link rel=stylesheet href="./theme.css">
<p class=sale>`;
  const read = vi.fn(async () => ".sale {}");
  await expect(
    findHtmlStyleMatches(
      source,
      "pages/order.html",
      source.indexOf("sale"),
      read,
    ),
  ).resolves.toMatchObject({
    kind: "matches",
    matches: [
      { path: "pages/theme.css", line: 1, column: 1, selector: ".sale" },
    ],
    partial: false,
  });
  expect(read).toHaveBeenCalledExactlyOnceWith("pages/theme.css", 512 * 1024);
});

it.each(["class=sale", 'class="sale"'])(
  "クラス名末尾の直後でも %s を見つける",
  (attribute) => {
    const source = `<p ${attribute}>商品</p>`;
    expect(
      htmlStyleDocument(
        source,
        "pages/order.html",
        source.indexOf("sale") + "sale".length,
      )?.className,
    ).toBe("sale");
  },
);

it("インライン SVG の style を同じ HTML の候補として扱い、変換を要する本文を部分結果として示す", async () => {
  const source = `<svg>
<style>.sale:hover {fill:green}</style>
<style><![CDATA[.sale:focus {fill:gray}]]></style>
<style>.sa&#108;e {fill:blue}</style>
<g class=sale />
</svg>`;
  const outcome = await findHtmlStyleMatches(
    source,
    "order.html",
    source.indexOf("class=sale") + 7,
    vi.fn(),
  );
  expect(outcome).toEqual({
    kind: "matches",
    className: "sale",
    partial: true,
    matches: [
      { path: "order.html", line: 2, column: 8, selector: ".sale:hover" },
      { path: "order.html", line: 3, column: 17, selector: ".sale:focus" },
    ],
  });
});

it.each([
  '<p class="sale"><style>.sale {}',
  '<svg><g class="sale"/><style>.sale {}',
  '<svg><g class="sale"/><style>.sale {}</svg><style>.sea {}',
])(
  "終了タグを入力する前の style から CSS の位置が分かる %s",
  async (source) => {
    await expect(
      findHtmlStyleMatches(
        source,
        "order.html",
        source.indexOf("sale"),
        vi.fn(),
      ),
    ).resolves.toEqual({
      kind: "matches",
      className: "sale",
      matches: [
        {
          path: "order.html",
          line: 1,
          column: source.indexOf(".sale") + 1,
          selector: ".sale",
        },
      ],
      partial: false,
    });
  },
);

it("同じ CSS の多数の候補で、BOM と CRLF、LF、CR を含む元の行番号と列を返す", async () => {
  const source = "<link rel=stylesheet href=main.css><p class=sale>";
  const css =
    "\uFEFF.sale {}\r\n" +
    "\n".repeat(500_000) +
    "footer .sale {}\r".repeat(99);
  const view = await findHtmlStyleMatches(
    source,
    "page.html",
    source.indexOf("sale"),
    async () => css,
  );
  expect(view).toMatchObject({
    kind: "matches",
    partial: false,
    matches: [
      { path: "main.css", line: 1, column: 1, selector: ".sale" },
      ...Array.from({ length: 99 }, (_, index) => ({
        path: "main.css",
        line: 500_002 + index,
        column: 8,
        selector: "footer .sale",
      })),
    ],
  });
});

it("style の type は HTML の完全一致を使い、link の CSS 型には MIME パラメーターを許す", () => {
  const source = `<!doctype html>
<style type=" text/css ">.sale { border: hidden }</style>
<style type="TEXT/CSS">.sale { border: solid }</style>
<link rel=stylesheet href=theme.css type="text/css; charset=utf-8">
<p class=sale>`;
  expect(
    htmlStyleDocument(source, "order.html", source.indexOf("class=sale") + 7),
  ).toEqual({
    className: "sale",
    paths: ["theme.css"],
    styles: [
      {
        offset: source.indexOf(".sale { border: solid"),
        text: ".sale { border: solid }",
      },
    ],
    partial: false,
  });
});
