import { expect, test } from "vitest";
import { markdownHeadings } from "./markdownHeadings.ts";

test("見出しと目次コメントの位置を元の行番号で返す", () => {
  const result = markdownHeadings(
    "# はじめに\n\n<!-- TOC -->\n\n次の節\n------\n",
  );
  expect(result).toEqual({
    headings: [
      {
        line: 1,
        depth: 1,
        label: "はじめに",
        slug: "はじめに",
        omitted: false,
      },
      { line: 5, depth: 2, label: "次の節", slug: "次の節", omitted: false },
    ],
    markers: [3],
    boundaries: [1, 2, 3, 4, 5, 7],
  });
});

test("目次の対象外の見出しもプレビューの描画順で採番する", () => {
  const text = [
    "> # 同じ",
    "",
    "- ## 同じ",
    "",
    "  <!-- omit from toc -->",
    "## 同じ",
    "",
    "## 同じ-1",
    "<!-- omit from toc -->",
    "## 同じ",
    "",
    "<!-- omit from toc -->",
    "",
    "## 別の節",
  ].join("\r\n");
  const result = markdownHeadings(text);
  expect(result.headings).toEqual([
    { line: 6, depth: 2, label: "同じ", slug: "同じ-2", omitted: false },
    { line: 8, depth: 2, label: "同じ-1", slug: "同じ-1-1", omitted: false },
    { line: 10, depth: 2, label: "同じ", slug: "同じ-3", omitted: true },
    { line: 14, depth: 2, label: "別の節", slug: "別の節", omitted: false },
  ]);
  expect(result.boundaries).not.toContain(10);
});

test("見出しの装飾・文字参照・句読点から表示名とリンク先を求める", () => {
  const text = [
    "## *HELLO*  [世界][ref] <b>Θ</b> &#x65E5; &amp; `A&B` C++ ・🙂",
    "",
    "上の行  ",
    "下の行",
    "======",
    "",
    "[ref]: guide.md",
    "",
    "## `&amp;` &amp; \\&amp;",
  ].join("\n");
  expect(markdownHeadings(text).headings).toEqual([
    {
      line: 1,
      depth: 2,
      label: "HELLO  世界 Θ 日 & A&B C++ ・🙂",
      slug: "hello--世界-θ-日--ab-c-",
      omitted: false,
    },
    {
      line: 3,
      depth: 1,
      label: "上の行 下の行",
      slug: "上の行-下の行",
      omitted: false,
    },
    {
      line: 9,
      depth: 2,
      label: "&amp; & &amp;",
      slug: "amp--amp",
      omitted: false,
    },
  ]);
});

test.each([
  ["```md\n<!-- TOC -->\n", []],
  ["~~~md\n<!-- TOC -->\n", []],
  ["<!-- コメントが続く\n", []],
  ["<textarea>\n<!-- TOC -->\n", []],
  ["```md\n<!-- TOC -->\n```\n", [6]],
  ["<!-- コメントが閉じる -->\n", [4]],
  ["<!-- コメントが閉じる -->\n\t", [4]],
])(
  "末尾のブロックに食い込まない位置だけを候補にする (%s)",
  (end, trailingBoundaries) => {
    const result = markdownHeadings("# 案内\n\n" + end);
    expect(result.markers).toEqual([]);
    expect(result.boundaries).toEqual([1, 2, 3, ...trailingBoundaries]);
  },
);

test("引用、リスト、コード、表、Setext 見出しを分断する行を除く", () => {
  const text = [
    "<!-- TOC -->",
    "",
    "> <!-- TOC -->",
    "",
    "- 項目",
    "",
    "  <!-- TOC -->",
    "",
    "  続き",
    "",
    "表 | 見出し",
    "--- | ---",
    "本文 | <!-- TOC -->",
    "",
    "    # コード",
    "",
    "    <!-- TOC -->",
    "",
    "本文",
    "---",
  ].join("\n");
  const result = markdownHeadings(text);
  expect(result.markers).toEqual([1]);
  expect(result.boundaries).toEqual([1, 2, 3, 4, 5, 10, 11, 14, 15, 18, 19]);
  expect(result.headings).toEqual([
    { line: 19, depth: 2, label: "本文", slug: "本文", omitted: false },
  ]);
});

test("リンク参照の直後に続くインデント付き本文をコードブロックに変えない", () => {
  const text = "# 案内\n[ref]: guide.md\n    本文\n";
  expect(markdownHeadings(text).boundaries).toEqual([1, 2, 4]);
});

test("改行の文字参照を1行の表示名にまとめ、行内の連続空白は残す", () => {
  const text = "#   A   B  &#13;&#10;  C";
  expect(markdownHeadings(text).headings[0].label).toBe("A   B C");
});

test("数式の中の見出しと目次コメントを無視し、見出し内の数式は原文で目次に載せる", () => {
  const text = [
    "$$",
    "# 数式の一部",
    "<!-- TOC -->",
    "",
    "$$",
    "",
    "# 確認 $x*y*+1$",
    "",
    "<!-- TOC -->",
  ].join("\n");
  expect(markdownHeadings(text)).toEqual({
    headings: [
      {
        line: 7,
        depth: 1,
        label: "確認 $x*y*+1$",
        slug: "確認-xy1",
        omitted: false,
      },
    ],
    markers: [9],
    boundaries: [1, 6, 7, 8, 9],
  });
});

test("数式中の行内のバッククォートと独立行のコードフェンスを区別する", () => {
  expect(markdownHeadings("$$\n\\text{``` }\nx\n$$\n").boundaries).toEqual([
    1, 5,
  ]);
  expect(
    markdownHeadings("$$\n\\text{``` }\n```\n$$\n").boundaries,
  ).not.toContain(5);
});
