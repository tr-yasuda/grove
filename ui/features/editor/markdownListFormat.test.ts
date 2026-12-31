import { expect, it } from "vitest";
import { markdownListFormat } from "./markdownListFormat.ts";
it("前後の空行を残し、選択した本文の行だけを作業項目にする", () => {
  expect(
    markdownListFormat("# 準備\r\n\r\n確認\r\n出発\r\n", 3, 4, "task"),
  ).toEqual({
    items: [
      { line: 3, before: "確認", after: "- [ ] 確認" },
      { line: 4, before: "出発", after: "- [ ] 出発" },
    ],
  });
});
it("既存リスト全体を番号付きにしても完了状態を消さない", () => {
  expect(
    markdownListFormat("- [x] 起動\n- 確認", 1, 2, "ordered").items.map(
      (item) => item.after,
    ),
  ).toEqual(["1. [x] 起動", "2. 確認"]);
});
it.each([
  [0, 1],
  [1, 0],
  [1, 2],
  [1.5, 1.5],
  [1, NaN],
])("範囲外の行は変換しない [%#]", (first, last) => {
  expect(() => markdownListFormat("本文", first, last, "bullet")).toThrow(
    "selection",
  );
});
it("先頭の設定欄をリストとして変換しない", () => {
  expect(() =>
    markdownListFormat("---\ntitle: Demo\n---\n本文", 2, 2, "bullet"),
  ).toThrow("metadata");
});
