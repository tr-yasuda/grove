import { expect, test } from "vitest";
import {
  parseMarkdownTable,
  serializeMarkdownTable,
} from "./markdownTableSource.ts";

test("セルの Markdown 原文を読み、変更したセル以外の表記と空白を保つ", () => {
  const source =
    " |  名前 | 状態 |\n | :----- | ----: |\n | **担当** | `a\\|b` |\t ";
  const table = parseMarkdownTable(source);
  expect(table).toEqual({
    rows: [
      ["名前", "状態"],
      ["**担当**", "`a\\|b`"],
    ],
    align: ["left", "right"],
  });
  expect(serializeMarkdownTable(table, source)).toBe(source);
  table.rows[1][0] = "*確認済み*";
  expect(serializeMarkdownTable(table, source)).toBe(
    " |  名前 | 状態 |\n | :----- | ----: |\n | *確認済み* | `a\\|b` |\t ",
  );
});

test("揃えだけを変えると元のハイフン数と他の空白を保つ", () => {
  const source = "A | B\n:----- | ----:\n X |  Y ";
  const table = parseMarkdownTable(source);
  table.align = ["center", "right"];
  expect(serializeMarkdownTable(table, source)).toBe(
    "A | B\n:-----: | ----:\n X |  Y ",
  );
});

test("新しい一列の表を空のセルも表として認識できる形で作る", () => {
  expect(
    serializeMarkdownTable({ rows: [["見出し"], [""]], align: [null] }),
  ).toBe("| 見出し |\n| --- |\n|  |");
});

test("行や列を追加・削除・移動しても残ったセルのエスケープと Markdown を保つ", () => {
  const source =
    "名前|状態|担当\n---|:---:|---:\na\\|b|**保留**|旧\n`c\\|d`|_済_|外";
  const table = parseMarkdownTable(source);
  const next = {
    rows: [
      [table.rows[0][1], "メモ", table.rows[0][0]],
      [table.rows[2][1], "", table.rows[2][0]],
      [table.rows[1][1], "新", table.rows[1][0]],
      ["", "追記", ""],
    ],
    align: [table.align[1], null, table.align[0]],
  };
  expect(serializeMarkdownTable(next, source)).toBe(
    "| 状態 | メモ | 名前 |\n| :---: | --- | --- |\n| _済_ |  | `c\\|d` |\n| **保留** | 新 | a\\|b |\n|  | 追記 |  |",
  );
});

test.each([
  "| 見出し |\n| --- |\n表の直後の段落",
  "A | B\n--- | ---\na |",
  "A | B\n--- | ---\na | b | c",
  "| A | B |\n| --- |\n| a | b |",
  "```\n| A |\n| --- |\n```",
  "| A |\n| --- |\n\n# 見出し",
])("列数や本文範囲を確定できない構造は開かない %j", (source) => {
  expect(() => parseMarkdownTable(source)).toThrow("structure");
});

test("裸の縦棒やセル内改行を拒否し、保存して読み直せない値は拒否する", () => {
  const original = "A|B\n---|---\nx|y";
  for (const [value, error] of [
    ["`a|b`", "pipe"],
    ["\\\\|", "pipe"],
    ["a\r\nb", "newline"],
    ["a\nb", "newline"],
    [" padded ", "structure"],
  ]) {
    const table = parseMarkdownTable(original);
    table.rows[1][0] = value;
    expect(() => serializeMarkdownTable(table, original)).toThrow(error);
  }
  expect(() =>
    serializeMarkdownTable({ rows: [["A"], ["x", "y"]], align: [null] }),
  ).toThrow("structure");
});

test("末尾が逆斜線のセルと区切りの間に空白を入れる", () => {
  const source = "A|B\n---|---\nx|y";
  const table = parseMarkdownTable(source);
  table.rows[1][0] = "C:\\";
  expect(serializeMarkdownTable(table, source)).toBe("A|B\n---|---\nC:\\ |y");
});

test("端のセルを空にしても、列と他のセルの空白を保つ", () => {
  const source = "A |B\t |C\n--- |--- |---\nx | y\t | z";
  const table = parseMarkdownTable(source);
  table.rows[1] = ["", table.rows[1][1], ""];
  expect(serializeMarkdownTable(table, source)).toBe(
    "A |B\t |C\n--- |--- |---\n| | y\t | |",
  );
});

test("全角空白とバックスラッシュを元のセル文字列に残す", () => {
  const source = "| A | B |\n| --- | --- |\n| 　a　 | \\\\\\| |";
  const table = parseMarkdownTable(source);
  expect(table.rows[1]).toEqual(["　a　", "\\\\\\|"]);
  expect(serializeMarkdownTable(table, source)).toBe(source);
});

test("区切りを補って見出しに解釈されるセルの表記と隣のセルの空白を保つ", () => {
  const source = "A|B\n---|---\nx|y";
  const table = parseMarkdownTable(source);
  table.rows[1][0] = "# 見出し";
  expect(serializeMarkdownTable(table, source)).toBe(
    "A|B\n---|---\n|# 見出し|y|",
  );
});

test("揃えの解除で単独の見出しに変わる一列の表に区切りを補う", () => {
  const source = "見出し\n-----:";
  const table = parseMarkdownTable(source);
  expect(table).toEqual({ rows: [["見出し"]], align: ["right"] });
  table.align[0] = null;
  expect(serializeMarkdownTable(table, source)).toBe("見出し\n|-----|");
});
