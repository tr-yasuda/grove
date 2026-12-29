import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import oniguruma from "vscode-oniguruma";
import { beforeAll, expect, test } from "vitest";
import {
  textMateBundle,
  textMateSample,
} from "../../../../test/fixtures/textMate.ts";
import { analyzeTextMate, textMateBindings } from "./grammar.ts";

const onigLib = {
  createOnigScanner: oniguruma.createOnigScanner,
  createOnigString: oniguruma.createOnigString,
};

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  await oniguruma.loadWASM(
    await readFile(require.resolve("vscode-oniguruma/release/onig.wasm")),
  );
});

test("XML と JSON の文法から参照先も読み、複数行コメントと UTF-16 の範囲を取り出す", async () => {
  const expected = [
    { suffix: ".ml", scope: "source.grove-ml" },
    { suffix: ".mll", scope: "source.grove-lexer" },
    { suffix: ".scm.example", scope: "source.grove-ml" },
  ];
  expect(textMateBindings(textMateBundle, onigLib)).toEqual(expected);
  for (const scope of ["source.grove-ml", "source.grove-lexer"]) {
    expect(
      await analyzeTextMate(textMateBundle, scope, textMateSample, onigLib),
    ).toEqual([
      { line: 1, start: 0, end: 3, color: "keyword" },
      { line: 1, start: 12, end: 16, color: "string" },
      { line: 2, start: 0, end: 10, color: "comment" },
      { line: 3, start: 0, end: 12, color: "comment" },
      { line: 3, start: 13, end: 16, color: "keyword" },
      { line: 3, start: 21, end: 23, color: "number" },
    ]);
  }
});

function jsonBundle(...grammars: object[]) {
  return {
    name: "Test.tmbundle",
    grammars: grammars.map((grammar, index) => ({
      name: `${index}.json`,
      source: JSON.stringify(grammar),
    })),
  };
}

const usable = {
  scopeName: "source.valid",
  fileTypes: [".ML"],
  patterns: [{ name: "keyword.control", match: "let" }],
};

test("不正な正規表現、外部参照、重複した文法や拡張子を拒否する", () => {
  expect(textMateBindings(jsonBundle(usable), onigLib)).toEqual([
    { suffix: ".ml", scope: "source.valid" },
  ]);
  expect(() =>
    textMateBindings(
      jsonBundle({ ...usable, patterns: [{ match: "[" }] }),
      onigLib,
    ),
  ).toThrow(/char-class/);
  for (const bundle of [
    jsonBundle({ ...usable, patterns: [{ include: "source.external" }] }),
    jsonBundle(usable, usable),
    jsonBundle(usable, { ...usable, scopeName: "source.other" }),
    jsonBundle({ ...usable, fileTypes: ["../invalid"] }),
    jsonBundle({ ...usable, fileTypes: undefined }),
    jsonBundle({ ...usable, patterns: { match: "let" } }),
  ])
    expect(() => textMateBindings(bundle, onigLib)).toThrow(/TextMate 文法/);
});

test("標準の plist 宣言と XML を検証し、独自の外部参照を読み込まない", () => {
  const original = textMateBundle.grammars[0];
  for (const source of [
    original.source.replace("www.apple.com", "external.example"),
    original.source.replace("</array></dict></plist>", "</dict></plist>"),
    '<!DOCTYPE plist [<!ENTITY reference SYSTEM "file:///unrequested">]><plist><dict/></plist>',
  ])
    expect(() =>
      textMateBindings(
        { ...textMateBundle, grammars: [{ ...original, source }] },
        onigLib,
      ),
    ).toThrow(/TextMate 文法/);
});

test("解析上限を超えた本文や未知のスコープを受け付けない", async () => {
  const bundle = jsonBundle(usable);
  for (const source of [
    "x".repeat(256 * 1024 + 1),
    "x".repeat(16_385),
    "\n".repeat(10_001),
  ])
    await expect(
      analyzeTextMate(bundle, usable.scopeName, source, onigLib),
    ).rejects.toThrow(/上限/);
  await expect(
    analyzeTextMate(bundle, "source.unknown", "let", onigLib),
  ).rejects.toThrow(/文法/);
});

test("相対参照は有効な repository の名前だけに解決し、別文法の参照は先方の直下から探す", async () => {
  const root = {
    ...usable,
    patterns: [
      {
        patterns: [{ include: "#nested" }, { include: "source.other#word" }],
        repository: { nested: { match: "nested", name: "keyword.control" } },
      },
    ],
  };
  const other = {
    scopeName: "source.other",
    repository: { word: { match: "word", name: "constant.numeric" } },
  };
  expect(textMateBindings(jsonBundle(root, other), onigLib)).toEqual([
    { suffix: ".ml", scope: root.scopeName },
  ]);
  expect(
    await analyzeTextMate(
      jsonBundle(root, other),
      root.scopeName,
      "nested word",
      onigLib,
    ),
  ).toEqual([
    { line: 1, start: 0, end: 6, color: "keyword" },
    { line: 1, start: 7, end: 11, color: "number" },
  ]);
  for (const include of ["#nested", "#missing", "source.other#missing", "#"]) {
    const bad = { ...root, patterns: [...root.patterns, { include }] };
    expect(() => textMateBindings(jsonBundle(bad, other), onigLib)).toThrow(
      /TextMate 文法/,
    );
  }
});

test("色付け時に使う名前とルールの型を登録前に検査する", () => {
  for (const property of [
    { name: 12 },
    { contentName: [] },
    { applyEndPatternLast: "yes" },
    { id: 3 },
    { captures: { "2147483647": { name: "keyword.control" } } },
  ]) {
    const grammar = { ...usable, patterns: [{ ...property, match: "let" }] };
    expect(() => textMateBindings(jsonBundle(grammar), onigLib)).toThrow(
      /TextMate 文法/,
    );
  }
});

test("共通ルールの相対参照は呼び出したパターンの repository を引き継ぐ", async () => {
  const bundle = jsonBundle({
    ...usable,
    repository: { fragment: { patterns: [{ include: "#word" }] } },
    patterns: [
      {
        patterns: [{ include: "#fragment" }],
        repository: { word: { name: "keyword.control", match: "hello" } },
      },
    ],
  });
  expect(textMateBindings(bundle, onigLib)).toEqual([
    { suffix: ".ml", scope: usable.scopeName },
  ]);
  expect(
    await analyzeTextMate(bundle, usable.scopeName, "hello", onigLib),
  ).toEqual([{ line: 1, start: 0, end: 5, color: "keyword" }]);
});

test("開始パターンを経由せず同じルールを参照する循環は登録できない", () => {
  const repeated = {
    ...usable,
    repository: { repeat: { patterns: [{ include: "#repeat" }] } },
  };
  expect(() =>
    textMateBindings(
      jsonBundle({ ...repeated, patterns: [{ include: "#repeat" }] }),
      onigLib,
    ),
  ).toThrow(/循環/);
  expect(() =>
    textMateBindings(
      jsonBundle({
        ...repeated,
        patterns: [
          { begin: "a", end: "b", patterns: [{ include: "#repeat" }] },
        ],
      }),
      onigLib,
    ),
  ).toThrow(/循環/);
  expect(() =>
    textMateBindings(
      jsonBundle({ ...usable, patterns: [{ include: "$self" }] }),
      onigLib,
    ),
  ).toThrow(/循環/);
  expect(() =>
    textMateBindings(
      jsonBundle(
        { ...usable, patterns: [{ include: "source.other" }] },
        { scopeName: "source.other", patterns: [{ include: "$base" }] },
      ),
      onigLib,
    ),
  ).toThrow(/循環/);
});

test("開始と終了を持つ入れ子のコメントは同じルールを再帰的に使える", async () => {
  const bundle = jsonBundle({
    ...usable,
    repository: {
      comment: {
        name: "comment.block",
        begin: "\\(\\*",
        end: "\\*\\)",
        patterns: [{ include: "#comment" }],
      },
    },
    patterns: [{ include: "#comment" }],
  });
  expect(textMateBindings(bundle, onigLib)).toEqual([
    { suffix: ".ml", scope: usable.scopeName },
  ]);
  expect(
    await analyzeTextMate(
      bundle,
      usable.scopeName,
      "(* outer (* inner *)\nouter *)",
      onigLib,
    ),
  ).toEqual([
    { line: 1, start: 0, end: 20, color: "comment" },
    { line: 2, start: 0, end: 8, color: "comment" },
  ]);
});

test("参照を解決するために深い展開が必要な文法は登録できない", () => {
  const repository = Object.fromEntries(
    Array.from({ length: 150 }, (_, index) => [
      `rule${index}`,
      index < 149
        ? { patterns: [{ include: `#rule${index + 1}` }] }
        : { match: "word" },
    ]),
  );
  expect(() =>
    textMateBindings(
      jsonBundle({ ...usable, patterns: [{ include: "#rule0" }], repository }),
      onigLib,
    ),
  ).toThrow(/参照を解決/);
});
