import { expect, test } from "vitest";
import { markdownUsageLinks } from "./markdownUsageLinks.ts";

test("同じ原稿へのリンクを元の行と列で返す", () => {
  expect(
    markdownUsageLinks("# 準備\n\n  [手順](#準備)\n", "docs/guide.md"),
  ).toEqual({
    links: [{ line: 3, column: 3, path: "docs/guide.md", fragment: "準備" }],
    omitted: 0,
  });
});

test("引用やリストの複数行リンクと表のリンクを原稿上の順序で返す", () => {
  const source = [
    "> - [x] **[続く",
    ">   ラベル](#準備)** と [別][ref]",
    "",
    "| 見出し |",
    "| --- |",
    String.raw`| [例\|説明](<#準備>) [参照][ref] | [余分](#対象外) |`,
    "",
    "[ref]: ../other%20guide.MARKDOWN&#35;次の章",
    "[unused]: #使われていない定義",
  ].join("\r\n");
  expect(markdownUsageLinks(source, "docs/guide.md")).toEqual({
    links: [
      { line: 1, column: 11, path: "docs/guide.md", fragment: "準備" },
      { line: 2, column: 19, path: "other guide.MARKDOWN", fragment: "次の章" },
      { line: 6, column: 3, path: "docs/guide.md", fragment: "準備" },
      { line: 6, column: 18, path: "other guide.MARKDOWN", fragment: "次の章" },
    ],
    omitted: 0,
  });
});

test("メタデータ、コード、数式、画像、HTML、未完成のリンクを数えない", () => {
  const source = [
    "---",
    "example: '[リンク](#準備)'",
    "---",
    "",
    "`[コード](#準備)` 🐾 [リンク](#%E6%BA%96%E5%82%99) ![図](#準備)",
    "",
    "    [コード](#準備)",
    "",
    "$$",
    "[数式](#準備)",
    "$$",
    "",
    "<!-- [コメント](#準備) -->",
    '<a href="#準備">HTML</a>',
    "",
    "[未完成](#準備",
  ].join("\n");
  expect(markdownUsageLinks(source, "guide.md")).toEqual({
    links: [{ line: 5, column: 17, path: "guide.md", fragment: "準備" }],
    omitted: 0,
  });
});

test("同じ行にある直接リンクと参照リンクをそれぞれの列で返す", () => {
  const source = [
    "`[同じ](#準備)` [同じ](#準備) [案内][] [案内]",
    "",
    "[案内]: ../例%23.md#準備",
  ].join("\n");
  expect(markdownUsageLinks(source, "docs/guide.md")).toEqual({
    links: [
      { line: 1, column: 13, path: "docs/guide.md", fragment: "準備" },
      { line: 1, column: 23, path: "例#.md", fragment: "準備" },
      { line: 1, column: 30, path: "例#.md", fragment: "準備" },
    ],
    omitted: 0,
  });
});

test("別の作業先、外部 URL、クエリ付き URL、見出しのないリンクを除く", () => {
  const source = [
    "[外部](https://example.com/doc.md#準備)",
    "[絶対](/doc.md#準備)",
    "[外側](../../doc.md#準備)",
    "[Git](../%2egit/doc.md#準備)",
    "[区切り](%2fdoc.md#準備)",
    "[クエリ](guide.md?表示#準備)",
    "[タイトル](guide.md)",
    "[別形式](guide.html#準備)",
    "[制御文字](#%00)",
    "[不正](#%z)",
    "[対象](./guide.md&#35;準備)",
  ].join("\n");
  expect(markdownUsageLinks(source, "docs/guide.md")).toEqual({
    links: [{ line: 11, column: 1, path: "docs/guide.md", fragment: "準備" }],
    omitted: 0,
  });
});

test("外側の縦棒がない表でもリンクの列を保ち、自動リンクや空のセルを数えない", () => {
  const source =
    "<https://test.example/#x>\n\n[a](#x) | column\n--|--\n[new](#x) | bar\n[tail](#x)";
  expect(markdownUsageLinks(source, "a.md")).toEqual({
    links: [3, 5, 6].map((line) => ({
      line,
      column: 1,
      path: "a.md",
      fragment: "x",
    })),
    omitted: 0,
  });
});
test("冒頭に書いた参照定義を本文から使った行をプレビューと同じように解決する", () => {
  const source = "---\n[r]: guide.md#setup\n---\n\n[案内][r]";
  expect(markdownUsageLinks(source, "other.md")).toEqual({
    links: [{ path: "guide.md", fragment: "setup", line: 5, column: 1 }],
    omitted: 0,
  });
});
