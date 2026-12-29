import { join } from "node:path";
import { expect, it } from "vitest";
import { readWebpackConfig } from "./config.ts";

const root = "/worktree";
const parse = (text: string, extension = "js") =>
  readWebpackConfig(join(root, `webpack.config.${extension}`), text);

it("CommonJS の静的なパスと既定の拡張子を展開する", () => {
  expect(
    parse(`
    const file = require("path");
    const parent = file.resolve(__dirname, "prefix");
    module.exports = { resolve: { alias: { basic: file.join(parent, "entry"), ignored: false } } };
  `),
  ).toEqual({
    aliases: new Map([
      ["basic", [join(root, "prefix", "entry")]],
      ["ignored", []],
    ]),
    extensions: [".js", ".json", ".wasm"],
    hasCustomResolution: false,
  });
});

it("ESM の名前付き import と import.meta.dirname を解決する", () => {
  expect(
    parse(
      `
    import { resolve as absolute } from "node:path";
    export default { mode: "development", resolve: {
      alias: { entry: absolute(import.meta.dirname, "entry") },
      extensions: [".tsx", ".json"],
    } };
  `,
      "mjs",
    ),
  ).toMatchObject({
    aliases: new Map([["entry", [join(root, "entry")]]]),
    extensions: [".tsx", ".json"],
  });
});

it("TypeScript の型専用 import は実行時のパス関数に使わない", () => {
  expect(
    parse(
      `
    import type { Configuration } from "webpack";
    import { type resolve, join } from "node:path";
    export default { resolve: {
      alias: {
        base: join(import.meta.dirname, "entry"),
        unknown: resolve(import.meta.dirname),
      },
      extensions: [".tsx", "..."],
    } };
  `,
      "ts",
    ),
  ).toMatchObject({
    aliases: new Map([
      ["base", [join(root, "entry")]],
      ["unknown", undefined],
    ]),
    extensions: [".tsx", ".js", ".json", ".wasm"],
  });
});

it.each([
  ["構文エラー", "module.exports = {"],
  ["複数の export", "module.exports = {}; module.exports = {};"],
  ["通常の代入", "module.exports = {}; something = {};"],
  ["関数で生成した設定", "module.exports = () => ({});"],
  ["関数の default export", "export default function config() {}"],
  [
    "ESM 内の CommonJS への代入",
    'import path from "node:path"; module.exports = {};',
  ],
  [
    "CommonJS の変数の上書き",
    'const __dirname = "/other"; module.exports = {};',
  ],
  ["const 以外の宣言", "let path; module.exports = {};"],
  [
    "分割代入",
    'const { resolve } = require("node:path"); module.exports = {};',
  ],
  ["展開による上書き", "module.exports = { ...other, resolve: {} };"],
  ["重複した名前", "module.exports = { resolve: {}, resolve: {} };"],
  ["計算されたキー", 'module.exports = { ["resolve"]: {} };'],
  ["継承プロパティ", "module.exports = { __proto__: {} };"],
  ["resolve の動的値", "module.exports = { resolve: pick() };"],
  [
    "別名の動的なオブジェクト",
    "module.exports = { resolve: { alias: pick() } };",
  ],
  [
    "拡張子の動的値",
    "module.exports = { resolve: { extensions: getExtensions() } };",
  ],
  ["拡張子の欠落", 'module.exports = { resolve: { extensions: [".js", ,] } };'],
  [
    "拡張子にディレクトリーを含む",
    'module.exports = { resolve: { extensions: [".js", "../out"] } };',
  ],
])("%s を含む設定から移動先を推測しない", (_case, config) => {
  expect(parse(config)).toBeUndefined();
});

it.each([
  ["未知の値", "other"],
  ["展開された引数", "path.resolve(...parts)"],
  ["空の path.join", "path.join()"],
  ["基準がない path.resolve", 'path.resolve("relative")'],
  ["引数が不正な path.dirname", "path.dirname()"],
  ["計算されたメソッド", 'path["resolve"](__dirname, "entry")'],
  ["引数の中にある不明な値", "path.resolve(__dirname, other)"],
  ["許可していないメソッド", 'path.normalize("entry")'],
  ["別名の配列に空きがある", '["./first", ,]'],
  ["別名の配列を展開", "[...paths]"],
  ["真を指す別名", "true"],
])("%s を参照する別名は位置を確定できない", (_case, value) => {
  const result = parse(`const path = require("node:path");
    module.exports = { resolve: { alias: { unusable: ${value}, usable: "./local" } } };
  `);
  expect(result?.aliases).toEqual(
    new Map([
      ["unusable", undefined],
      ["usable", ["./local"]],
    ]),
  );
});

it("別名がない設定と変更された解決規則を区別する", () => {
  expect(parse("module.exports = {};")?.aliases.size).toBe(0);
  expect(
    parse("module.exports = { resolve: { byDependency: {} } };")
      ?.hasCustomResolution,
  ).toBe(true);
});
