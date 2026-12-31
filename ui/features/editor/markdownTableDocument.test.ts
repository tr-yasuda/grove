import { expect, it } from "vitest";
import {
  openMarkdownTable,
  editMarkdownTable,
} from "./markdownTableDocument.ts";

it("未保存の段落間に新しい表を挿入し、行末の種類と次の段落を保つ", () => {
  const text = "# Notes\r\n\r\nNext";
  const target = openMarkdownTable(text, 2);
  expect(target.original).toBeUndefined();
  const edit = editMarkdownTable(target, {
    rows: [
      ["Task", "Count"],
      ["Review", "2"],
    ],
    align: [null, "right"],
  });
  expect(edit.text.startsWith("# Notes\r\n\r\n|")).toBe(true);
  expect(edit.text.endsWith("\r\n\r\nNext")).toBe(true);
  expect(edit.text.replaceAll("\r\n", "")).not.toContain("\n");
  expect(openMarkdownTable(edit.text, 4).table).toEqual({
    rows: [
      ["Task", "Count"],
      ["Review", "2"],
    ],
    align: [null, "right"],
  });
});
it("コード例と同じ表が繰り返されてもカーソル下の表だけを書き換える", () => {
  const table = "| A | B |\n| --- | --- |\n| x | y |";
  const before =
    "\x60\x60\x60md\n" + table + "\n\x60\x60\x60\n\n" + table + "\n\n";
  const text = before + table + "\n\n後文\n";
  expect(() => openMarkdownTable(text, 4)).toThrow("position");
  const target = openMarkdownTable(text, 13);
  expect(target.original).toBe(table);
  const edit = editMarkdownTable(target, {
    rows: [
      ["A", "B"],
      ["x", "z"],
    ],
    align: [null, null],
  });
  expect(edit.text).toBe(before + table.replace(" y ", " z ") + "\n\n後文\n");
});
it.each([
  ["# Header\n\n\x60\x60\x60\n\n\x60\x60\x60", 4],
  ["- first\n\n  - second", 2],
  ["<!-- hidden\n\n-->", 2],
  ["# H\n\n> A | B\n> ---|---\n> 1 | 2", 4],
  ["# H\n\n\x60\x60\x60\n", 4],
  ["A\n\nB", 1],
])("本文や別のブロックに入り込む作成位置を拒否する（%#）", (text, line) => {
  expect(() => openMarkdownTable(text, line)).toThrow("position");
});
it("空の文書に作成し、表の後ろに余分な改行を足さない", () => {
  const target = openMarkdownTable("", 1);
  const edit = editMarkdownTable(target, {
    rows: [["A"], ["1"]],
    align: [null],
  });
  expect(edit.text.endsWith("\n")).toBe(false);
  expect(openMarkdownTable(edit.text, 3).table?.rows).toEqual([["A"], ["1"]]);
});

it("末尾の空行で表を作成しても既存の最終改行を残す", () => {
  const target = openMarkdownTable("# Guide\n", 2);
  const edit = editMarkdownTable(target, {
    rows: [["A"], ["1"]],
    align: [null],
  });
  expect(edit.text.endsWith("\n")).toBe(true);
});
it("混在改行や範囲外の位置には書き込まない", () => {
  for (const [text, line] of [
    ["# A\r\n\n", 2],
    ["x", 0],
    ["", 2],
  ] as const)
    expect(() => openMarkdownTable(text, line)).toThrow("position");
});
it("新規表のセル端の空白を黙って取り除かない", () => {
  expect(() =>
    editMarkdownTable(openMarkdownTable("", 1), {
      rows: [[" A "]],
      align: [null],
    }),
  ).toThrow("structure");
});
it.each(["---", "+++"])("先頭の %s 内の空行や表を変更しない", (mark) => {
  const text = [
    mark,
    "title: Guide",
    "",
    "|meta|",
    "|---|",
    mark,
    "",
    "# Body",
  ].join("\n");
  for (const line of [3, 4])
    expect(() => openMarkdownTable(text, line)).toThrow("position");
  expect(openMarkdownTable(text, 7).table).toBeUndefined();
});
