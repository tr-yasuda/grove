import { expect, it } from "vitest";
import { markdownHeadingLevel } from "./markdownHeadingLevel.ts";

it("本文の強調を残して見出しにする", () => {
  expect(markdownHeadingLevel("前\n\n準備 **必須**\n\n後", 3, 3, 2)).toEqual({
    first: 3,
    last: 3,
    before: "準備 **必須**",
    after: "## 準備 **必須**",
    previousLevel: 0,
  });
});

it("ATX 見出しのレベルだけを変更して行内の記号と空白を保つ", () => {
  const source = "  ###\t[準備](guide.md)   ###  ";
  expect(markdownHeadingLevel(source, 1, 1, 6)).toEqual({
    first: 1,
    last: 1,
    before: source,
    after: source.replace("###", "######"),
    previousLevel: 3,
  });
});

it("Setext 見出しの下線にカーソルを置いても見出し全体を変換する", () => {
  expect(markdownHeadingLevel("前\n\n題\n===\n\n後", 4, 4, 3)).toEqual({
    first: 3,
    last: 4,
    before: "題\n===",
    after: "### 題",
    previousLevel: 1,
  });
});

it("見出しを本文に戻すときに前後の段落と分ける", () => {
  expect(markdownHeadingLevel("前\n## 準備 **必須** ##\n後", 2, 2, 0)).toEqual({
    first: 2,
    last: 2,
    before: "## 準備 **必須** ##",
    after: "\n準備 **必須**\n",
    previousLevel: 2,
  });
});

it("空行で囲まれた見出しを本文に戻すときは空行を増やさない", () => {
  expect(markdownHeadingLevel("前\n\n準備\n---\n\n後", 3, 4, 0).after).toBe(
    "準備",
  );
});

it("本文または見出しレベルが同じなら原稿を整形しない", () => {
  expect(markdownHeadingLevel("題\n===", 1, 1, 1).after).toBe("題\n===");
  expect(markdownHeadingLevel("題  ", 1, 1, 0).after).toBe("題  ");
});

it("本文末尾のハッシュが見出しの閉じ記号に変わらないようにする", () => {
  expect(markdownHeadingLevel("記号 ###\n", 1, 1, 2).after).toBe(
    "## 記号 ### #",
  );
});

it.each([
  ["複数行段落", "前\n後", 1, 1, 2],
  ["複数行の Setext 見出し", "前\n後\n===", 3, 3, 2],
  ["複数ブロック", "# 題\n\n本文", 1, 3, 0],
  ["空行", "# 題\n\n本文", 2, 2, 2],
  ["表", "項 | 値\n--- | ---\n1 | 2", 1, 1, 2],
  ["本文のリスト項目", "- 項目", 1, 1, 2],
  ["引用内の見出し", "> # 題", 1, 1, 0],
  ["コードフェンス", "```md\n# 題\n```", 2, 2, 0],
  ["インデントコード", "    # 題", 1, 1, 0],
  ["未変換の参照定義", "[項目]: /foo\n\n[項目]", 1, 1, 2],
  ["設定欄の中", "---\ntitle: 題\n---\n後", 2, 2, 2],
  ["外すとリストになる見出し", "# - 項目", 1, 1, 0],
  ["外すと参照定義になる見出し", "# [項目]: /foo\n\n[項目]", 1, 1, 0],
])("%sを含む対象は原稿に反映できない", (_label, text, first, last, level) => {
  expect(() => markdownHeadingLevel(text, first, last, level)).toThrow(
    "structure",
  );
});

it("強調とインライン HTML の中身を保って見出しにする", () => {
  expect(
    markdownHeadingLevel("題 <kbd>Key</kbd> **太字**", 1, 1, 2).after,
  ).toBe("## 題 <kbd>Key</kbd> **太字**");
});

it("HTML によって描画時に本文と見出しの構造が変わると反映できない", () => {
  expect(() => markdownHeadingLevel("題 <p>中</p>\n\n後", 1, 1, 2)).toThrow(
    "structure",
  );
});

it("前方の HTML が生成した見出しタグを飲み込むと反映できない", () => {
  expect(() =>
    markdownHeadingLevel("前 <select>\n\n題\n\n後", 3, 3, 2),
  ).toThrow("structure");
});

it("文書内の独立した HTML コメントは変換を妨げない", () => {
  expect(markdownHeadingLevel("<!-- 目次 -->\n\n題", 3, 3, 2).after).toBe(
    "## 題",
  );
});

it("空白に見える非改行スペースを含む前後の本文を分ける", () => {
  expect(markdownHeadingLevel("\u00a0\n## 題\n\u00a0", 2, 2, 0).after).toBe(
    "\n題\n",
  );
});
it("複数行段落は本文のままでも1ブロックと誤認しない", () => {
  expect(() => markdownHeadingLevel("甲\n乙", 1, 1, 0)).toThrow("structure");
});
it("複数行の下線見出しは同じレベルでも対象外にする", () => {
  expect(() => markdownHeadingLevel("甲\n乙\n===", 1, 3, 1)).toThrow(
    "structure",
  );
});
it("全角空白の字下げを見出しでも失わない", () => {
  expect(markdownHeadingLevel("　題", 1, 1, 3).after).toBe("### &#12288;題");
});
it("末尾の全角空白も見出しで失わない", () => {
  expect(markdownHeadingLevel("題　", 1, 1, 2).after).toBe("## 題&#12288;");
});
it("下線見出しに含まれる周囲の全角空白は表示を変えない", () => {
  expect(markdownHeadingLevel("　題　\n===", 1, 2, 2).after).toBe("## 　題　");
});
it.each([
  ["題　  ", "## 題&#12288;  "],
  ["題　\t", "## 題&#12288;\t"],
  ["\u00a0題", "## &#160;題"],
  ["題\u00a0", "## 題&#160;"],
])("端にある空白の表示を維持する（%#）", (body, after) => {
  expect(markdownHeadingLevel(body, 1, 1, 2).after).toBe(after);
});
it("冒頭の水平線の間にある見出しを設定欄として除外しない", () => {
  expect(markdownHeadingLevel("---\n\n## 題\n\n---", 3, 3, 3).after).toBe(
    "### 題",
  );
});
