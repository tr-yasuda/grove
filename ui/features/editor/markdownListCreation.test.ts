import { expect, it } from "vitest";
import { createMarkdownList } from "./markdownListCreation.ts";

it("選択した本文行を箇条書きにして置換部分だけを返す", () => {
  expect(createMarkdownList("前文\n\nりんご\n梨\n\n後文", 3, 4, "bullet")).toBe(
    "- りんご\n- 梨",
  );
});

it("本文行を1からの連番で番号付きリストにする", () => {
  expect(createMarkdownList("甲\n乙\n", 1, 2, "ordered")).toBe("1. 甲\n2. 乙");
});

it("本文行を未完了のチェックリストにする", () => {
  expect(createMarkdownList("甲\n乙", 1, 2, "task")).toBe("- [ ] 甲\n- [ ] 乙");
});

it.each([
  ["段落の一部", "前の行\n甲\n乙\n後の行", 2, 3],
  ["空行を含む選択", "甲\n\n乙", 1, 3],
  ["既存のリスト", "- 甲\n- 乙", 1, 2],
  ["引用", "> 甲\n> 乙", 1, 2],
  ["コード", "```text\n甲\n乙\n```", 2, 3],
  ["表", "| 見出し |\n| --- |\n| 値 |", 3, 3],
  ["前のリストへの結合", "- 前\n\n甲\n乙", 3, 4],
  ["後のリストへの結合", "甲\n乙\n\n- 後", 1, 2],
  ["意図しないチェックボックス", "[x] 甲\n乙", 1, 2],
  ["行をまたぐ強調", "**甲\n乙**", 1, 2],
  ["行末のハード改行", "甲  \n乙", 1, 2],
  ["参照定義と本文", "[参照]: /link\n\n甲\n乙", 1, 4],
])("%sを変換できないときに置換を返さない", (_label, source, start, end) => {
  expect(() => createMarkdownList(source, start, end, "bullet")).toThrow(
    "structure",
  );
});

it("行内の装飾や参照リンクが同じ内容を指すときは原文を保つ", () => {
  expect(
    createMarkdownList("[先]: /docs\n\n **甲**\n  [乙][先]\n", 3, 4, "task"),
  ).toBe("- [ ]  **甲**\n- [ ]   [乙][先]");
});

it("複数行を囲むHTMLの要素が項目境界で分割される場合は拒む", () => {
  expect(() => createMarkdownList("<em>甲\n乙</em>", 1, 2, "bullet")).toThrow(
    "html",
  );
});

it("別ブロックで開かれたHTMLの要素の内側は変換しない", () => {
  expect(() =>
    createMarkdownList("<ul>\n\n甲\n乙\n\n</ul>", 3, 4, "bullet"),
  ).toThrow("html");
});

it("選択範囲を囲まない独立したHTMLブロックは残して変換する", () => {
  expect(createMarkdownList("<div>前</div>\n\n甲\n乙", 3, 4, "bullet")).toBe(
    "- 甲\n- 乙",
  );
});
it.each(["A <em>B", "A <em>B</strong>", "A <small>B</small>"])(
  "構造を確認できない HTML を保護する（%s）",
  (body) => {
    expect(() => createMarkdownList(body, 1, 1, "bullet")).toThrow("html");
  },
);
it("行内に閉じた装飾がある本文をリストにする", () => {
  expect(
    createMarkdownList("A <em>B</em>\nC <!-- TODO -->", 1, 2, "ordered"),
  ).toBe("1. A <em>B</em>\n2. C <!-- TODO -->");
});
it("コメントを2項目に分けて表示が変わる場合は拒否する", () => {
  expect(() => createMarkdownList("A <!-- x\ny -->", 1, 2, "bullet")).toThrow(
    "structure",
  );
});
