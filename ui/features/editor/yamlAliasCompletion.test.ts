import { expect, test } from "vitest";
import { completeYamlAlias } from "./yamlAliasCompletion.ts";

test("裸のアスタリスクの直後で先行するアンカーを補完する", () => {
  const text = "a: &base 1\nout: *";
  expect(completeYamlAlias({ text, cursor: 17 })).toEqual({
    start: 17,
    end: 17,
    names: [{ name: "base", offset: 3 }],
  });
});

test("別文書と後続の名前を除き、同名の直前の定義から順に返す", () => {
  const text = [
    "outside: &outside 0",
    "---",
    "before: &base 1",
    "other: &other 2",
    "current: &base 3",
    "output: *bane",
    "later: &later 4",
  ].join("\r\n");
  const start = text.indexOf("*bane") + 1;
  expect(completeYamlAlias({ text, cursor: start + 2 })).toEqual({
    start,
    end: start + "bane".length,
    names: [
      { name: "base", offset: text.lastIndexOf("&base") },
      { name: "other", offset: text.indexOf("&other") },
    ],
  });
});

test.each([
  "x: [*",
  "x: {k: *",
  "x: [*, unchanged]",
  "x: {k: *}",
  "x: {* : unchanged}",
  "* : unchanged",
  "? *\n: unchanged",
  "- *",
])("編集中のコレクションにあるエイリアスを認識する (%s)", (input) => {
  const definition = input.startsWith("- ") ? "- &base 1" : "a: &base 1";
  const text = definition + "\n" + input;
  const cursor = text.indexOf("*") + 1;
  expect(completeYamlAlias({ text, cursor })).toEqual({
    start: cursor,
    end: cursor,
    names: [{ name: "base", offset: definition.indexOf("&") }],
  });
});

test.each([
  'x: "*base"',
  "x: 'foo *base'",
  'x: "*base',
  "x: # *base",
  "x: |\n  *base",
  "x: plain *base",
  "x: {key:*base}",
  "x: !!str *",
  "x: &invalid *",
  "x: * extra",
  "*: value",
  "x: {*: value}",
  "a: &invalid *base\nx: *",
  "a: &invalid &second 2\nx: *",
  "---\nx: *",
  "...\nx: *",
])(
  "補完位置と定義を YAML として確認できない場合は候補を返さない (%s)",
  (input) => {
    const text = "a: &base 1\n" + input;
    expect(
      completeYamlAlias({ text, cursor: text.lastIndexOf("*") + 1 }),
    ).toBeUndefined();
  },
);

test("BOM と UTF-16 の位置を保ち、名前全体を置き換える", () => {
  const text = "\uFEFF🐿: &基.本 1\r\nx: *基.誤";
  const start = text.indexOf("*") + 1;
  expect(completeYamlAlias({ text, cursor: start + 2 })).toEqual({
    start,
    end: start + "基.誤".length,
    names: [{ name: "基.本", offset: text.indexOf("&") }],
  });
});

test("本文とファイル全体の記号数が上限を超えた場合は候補を返さない", () => {
  const start = "a: &base 1\nx: *";
  const cursor = start.length;
  const oversized = start + "\n# " + "a".repeat(512 * 1024);
  const excessSymbols = start + "\n---\n" + "- &anchor 1\n".repeat(10_000);
  expect(completeYamlAlias({ text: oversized, cursor })).toBeUndefined();
  expect(completeYamlAlias({ text: excessSymbols, cursor })).toBeUndefined();
});

test.each([
  "%YAML 1.1\n---\n",
  "%YAML 01.01\n---\n",
  "# 前文\u0085%YAML 1.1\n---\n",
  "",
])(
  "改行の解釈で文書の境界が変わる場合は別文書の名前を補完しない %j",
  (prefix) => {
    const text = prefix + "a: &base 1 # 注記\u0085---\nx: *";
    expect(completeYamlAlias({ text, cursor: text.length })).toBeUndefined();
  },
);

test("先頭文書が有効でも補完対象の文書に余分な値があれば候補を返さない", () => {
  const text = "other: 1\n---\na: &base 1\nx: *base extra";
  expect(
    completeYamlAlias({ text, cursor: text.indexOf("*") + 1 }),
  ).toBeUndefined();
});

test("補完後の暗黙のブロックキーが上限を超える名前を除く", () => {
  const fits = "f".repeat(1022);
  const over = "o".repeat(1023);
  const text = `a: &${fits} 1\nb: &${over} 2\n*z : kept`;
  const cursor = text.indexOf("*z") + 2;
  expect(completeYamlAlias({ text, cursor })?.names).toEqual([
    { name: fits, offset: 3 },
  ]);
});

test("フローシーケンス内の暗黙キーではタグと入れ子の括弧も長さに含める", () => {
  const fits = "f".repeat(1014);
  const over = "o".repeat(1015);
  const text = `a: &${fits} 1\nb: &${over} 2\nout: [!!seq [*z] : kept]`;
  const cursor = text.indexOf("*z") + 2;
  expect(completeYamlAlias({ text, cursor })?.names).toEqual([
    { name: fits, offset: 3 },
  ]);
});

test.each([
  "out: *z",
  "? *z\n: kept",
  "out: [? *z : kept]",
  "out: {*z : kept}",
])("長さの制限がない位置では長い名前も補完する (%s)", (input) => {
  const name = "n".repeat(1025);
  const text = `a: &${name} 1\n${input}`;
  const cursor = text.indexOf("*z") + 2;
  expect(completeYamlAlias({ text, cursor })?.names).toEqual([
    { name, offset: 3 },
  ]);
});
