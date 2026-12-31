import { expect, it } from "vitest";
import { markdownImageEdit } from "./markdownInsertImage.ts";

function insert(source: string, start: number, end = start, alt = "図") {
  return markdownImageEdit({
    source,
    start,
    end,
    documentPath: "docs/start.md",
    imagePath: "img/map.png",
    alt,
    title: "",
  });
}

it.each([
  "",
  "前後",
  "a ![図](../img/map.png)\n\n",
  "> ",
  "- ",
  "| キー | 図 |\n|-|-|\n| 入力 | ",
])("原稿末尾の空位置に画像を追加する %s", (source) => {
  expect(insert(source, source.length)).toEqual({
    from: source.length,
    to: source.length,
    text: "![図](../img/map.png)",
  });
});
it("重複する語の選択位置だけを相対画像に変える", () => {
  const source = "🌿 図\r\n\r\n図と軸";
  const start = source.lastIndexOf("図");
  expect(insert(source, start, start + 1, "地図")).toEqual({
    from: start,
    to: start + 1,
    text: "![地図](../img/map.png)",
  });
});
it.each([
  ["`本文`", 2],
  ["~~~md\n本文\n~~~", 7],
  ["<!-- 本文 -->", 6],
  ["    本文", 5],
  ["---\ntitle: 本文\n---", 12],
  ["[既存](本文)", 6],
  ["<span hidden>本文</span>", 14],
  ["<textarea>本文</textarea>", 11],
  ["# 見出し", 3],
  ["🌿", 1],
  ["本文", -1],
  ["本文", 3],
] as const)(
  "原稿の文脈と位置を守れないときは挿入を断る %s",
  (source, start) => {
    expect(() => insert(source, start)).toThrow(
      source === "🌿" || start < 0 || start > source.length
        ? "selection"
        : "structure",
    );
  },
);
it.each(["前\n後", "**太字**", "[説明](a)", "\n"])(
  "複数行や既存の構文 %s は消さない",
  (source) => {
    expect(() => insert(source, 0, source.length)).toThrow(
      source.includes("\n") ? "selection" : "structure",
    );
  },
);
it("選択範囲のない装飾画像では代替テキストを空にできる", () => {
  expect(insert("前 後", 1, 1, "").text).toBe("![](../img/map.png)");
});
it("同じタイトルと代替テキストの画像をもう一度挿入できる", () => {
  const source = '![図](../img/map.png "説明") の次にも';
  const edit = markdownImageEdit({
    source,
    start: source.length,
    end: source.length,
    documentPath: "docs/start.md",
    imagePath: "img/map.png",
    alt: "図",
    title: "説明",
  });
  expect(edit.text).toBe('![図](../img/map.png "説明")');
});
it.each([
  "# *文字*",
  "## [文字](doc.md)",
  '<span aria-hidden="TRUE">文字</span>',
])("見出しIDと非表示範囲を守る %s", (source) => {
  const from = source.indexOf("文字");
  expect(() => insert(source, from, from + 2)).toThrow("structure");
});
it.each([
  [0, 1],
  [1, 2],
])("絵文字の片側だけを置換しない %s-%s", (from, to) => {
  expect(() => insert("🌿", from, to)).toThrow("selection");
});
it.each(["+++\nphoto: 図\n+++", "---\n\n図\n\n---"])(
  "冒頭のメタデータに画像を挿入しない %s",
  (source) => {
    const at = source.indexOf("図");
    expect(() => insert(source, at, at + 1)).toThrow("structure");
  },
);
it.each([
  "<button>文字</button>",
  "<details>文字</details>",
  "<span inert>文字</span>",
  "<kbd>文字</kbd>",
  "<samp>文字</samp>",
])("非表示や操作用の要素とコードの中を置換しない %s", (source) => {
  const from = source.indexOf("文字");
  expect(() => insert(source, from, from + 2)).toThrow("structure");
});
it.each([
  "[文字](other.png)",
  "[前文字後](doc.md)",
  '<a href="other.png">文字</a>',
])("既存のリンクの表示や移動先を画像に置き換えない %s", (source) => {
  const from = source.indexOf("文字");
  expect(() => insert(source, from, from + 2)).toThrow("structure");
});
