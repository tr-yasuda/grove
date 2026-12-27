import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { parseDocumentSymbols } from "./documentSymbols.ts";

const cwd = resolve("worktree");
const path = "example~draft.go";
const uri = pathToFileURL(join(cwd, path)).href;
const lines = ["package example", "type Wallet struct {", "\tTotal int", "}"];
const document = { cwd, path, lines };
const range = (
  startLine: number,
  startColumn: number,
  endLine: number,
  endColumn: number,
) => ({
  start: { line: startLine, character: startColumn },
  end: { line: endLine, character: endColumn },
});
const wallet = {
  name: "Wallet",
  kind: 23,
  range: range(1, 0, 3, 1),
  selectionRange: range(1, 5, 1, 11),
};
const flatTotal = {
  name: "Total",
  kind: 8,
  containerName: "Wallet",
  location: { uri, range: range(2, 1, 2, 10) },
};

test("平坦なシンボルは範囲と所属名が重なっても本文順の兄弟として扱う", () => {
  const { location } = flatTotal;
  const flatWallet = {
    name: "Wallet",
    kind: 23,
    location: { uri, range: wallet.range },
  };
  expect(parseDocumentSymbols([flatTotal, flatWallet], document)).toEqual([
    { name: "Wallet", kind: 23, range: wallet.range, children: [] },
    { name: "Total", kind: 8, range: location.range, children: [] },
  ]);
});

test("URI のエンコードが違っても現在の文書と同じファイルなら取得する", () => {
  const alternateUri = uri.replace("example~draft", "example%7Edraft");
  expect(
    parseDocumentSymbols(
      [
        {
          ...flatTotal,
          location: { ...flatTotal.location, uri: alternateUri },
        },
      ],
      document,
    ),
  ).toEqual([
    { name: "Total", kind: 8, range: flatTotal.location.range, children: [] },
  ]);
});

test.each([
  {
    name: "別ファイル",
    value: [
      {
        ...flatTotal,
        location: {
          ...flatTotal.location,
          uri: pathToFileURL(join(cwd, "other.go")).href,
        },
      },
    ],
  },
  { name: "混在", value: [wallet, flatTotal] },
  { name: "子で混在", value: [{ ...wallet, children: [flatTotal] }] },
  {
    name: "単一要素で曖昧",
    value: [{ ...wallet, location: flatTotal.location }],
  },
  {
    name: "範囲外の選択",
    value: [{ ...wallet, selectionRange: range(0, 0, 0, 7) }],
  },
  { name: "存在しない行", value: [{ ...wallet, range: range(1, 0, 5, 1) }] },
  { name: "空白だけの名前", value: [{ ...wallet, name: "  \t" }] },
])("文書構造の不正な応答を失敗として扱う（$name）", ({ value }) => {
  expect(parseDocumentSymbols(value, document)).toBeUndefined();
});

test("UTF-16 のサロゲート対を分割せず行末を超える列は行末までに丸める", () => {
  const symbol = {
    name: "Wallet",
    kind: 23,
    range: range(0, 0, 0, 100),
    selectionRange: range(0, 3, 0, 9),
  };
  expect(
    parseDocumentSymbols([symbol], { ...document, lines: ["//😀Wallet"] }),
  ).toBeUndefined();
  const selectionRange = range(0, 4, 0, 10);
  expect(
    parseDocumentSymbols([{ ...symbol, selectionRange }], {
      ...document,
      lines: ["//😀Wallet"],
    }),
  ).toEqual([
    { ...symbol, range: range(0, 0, 0, 10), selectionRange, children: [] },
  ]);
});

test("行末を超える選択範囲は行末に丸めてから宣言範囲に収まるか確かめる", () => {
  const symbol = {
    name: "Foo",
    kind: 13,
    range: range(0, 0, 0, 7),
    selectionRange: range(0, 4, 0, 20),
  };
  expect(
    parseDocumentSymbols([symbol], { ...document, lines: ["var Foo"] }),
  ).toEqual([{ ...symbol, selectionRange: range(0, 4, 0, 7), children: [] }]);
});

test("宣言がない場合は空の構造を返す", () => {
  expect(parseDocumentSymbols(null, document)).toEqual([]);
  expect(parseDocumentSymbols([], document)).toEqual([]);
});

test("深い階層や祖先名の繰り返しで構造の表示に必要な容量が膨らむ応答を拒否する", () => {
  type Nested = typeof wallet & { children?: Nested[] };
  let nested: Nested = wallet;
  for (let depth = 0; depth < 64; depth++)
    nested = { ...wallet, children: [nested] };
  expect(parseDocumentSymbols([nested], document)).toBeUndefined();
  const longName = "a".repeat(1024 * 1024);
  const children = Array.from({ length: 8 }, () => wallet);
  expect(
    parseDocumentSymbols([{ ...wallet, name: longName, children }], document),
  ).toBeUndefined();
});
