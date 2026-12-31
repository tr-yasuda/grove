import { expect, test } from "vitest";
import { analyzeSnippet } from "./snippetLanguageService.ts";

test("同じ JavaScript の例にあるプロパティ名で入力途中の名前を補完する", async () => {
  const text = 'const user = { displayName: "例", id: 1 };\r\nuser.dis';
  const result = await analyzeSnippet("js", text, text.length);

  expect(result.suggestions).toContainEqual({
    label: "displayName",
    from: text.length - 3,
    to: text.length,
    text: "displayName",
  });
});

test("CRLF とサロゲートペアの後の構文エラーを本文の範囲で示す", async () => {
  const text = 'const label = "🎸";\r\nconst broken = ;';
  const result = await analyzeSnippet("ts", text, text.length);

  expect(result.diagnostics).toEqual([
    { message: "Expression expected.", from: 36, to: 37 },
  ]);
});

test("カーソルより前の文字で候補を絞り入力途中の名前全体を置き換える", async () => {
  const text = 'const user = { displayName: "例", id: 1 };\nuser.disWrong';
  const result = await analyzeSnippet("ts", text, 50);

  expect(result.suggestions).toEqual([
    { label: "displayName", from: 47, to: 55, text: "displayName" },
  ]);
});

test("候補と構文エラーが多い例でも返却件数を制限する", async () => {
  const properties = Array.from(
    { length: 80 },
    (_, index) => `part${index}: 0`,
  );
  const errors = "let broken = ;\n".repeat(40);
  const text = `${errors}const example = { ${properties.join(", ")} };\nexample.part`;
  const result = await analyzeSnippet("js", text, text.length);

  expect.soft(result.suggestions).toHaveLength(60);
  expect(result.diagnostics).toHaveLength(30);
});

test("診断だけを求めたときに本文末尾のエラー位置を保つ", async () => {
  const text = "const value =";
  const result = await analyzeSnippet("js", text, -1);

  expect.soft(result.suggestions).toEqual([]);
  expect(result.diagnostics).toEqual([
    { message: "Expression expected.", from: text.length, to: text.length },
  ]);
});

test("現在の例の宣言とキーワードだけを補完し未解決の名前は診断しない", async () => {
  const otherText = "const externalReference = () => 1;\nex";
  const other = await analyzeSnippet("js", otherText, otherText.length);
  expect(other.suggestions.map(({ label }) => label)).toContain(
    "externalReference",
  );

  const text = "const exportTitle = '例';\nexternalReference();\nex";
  const result = await analyzeSnippet("js", text, text.length);
  const labels = result.suggestions.map(({ label }) => label);

  expect.soft(labels).toContain("exportTitle");
  expect.soft(labels).toContain("export");
  expect.soft(labels).not.toContain("externalReference");
  expect(result.diagnostics).toEqual([]);
});

test("TypeScript の型注釈を JavaScript の構文エラーとして示す", async () => {
  const text = "let x: string;";
  const javascript = await analyzeSnippet("js", text, -1);
  const typescript = await analyzeSnippet("ts", text, -1);

  expect(javascript.diagnostics).toEqual([
    {
      message: "Type annotations can only be used in TypeScript files.",
      from: 7,
      to: 13,
    },
  ]);
  expect(typescript.diagnostics).toEqual([]);
});

test("別の位置にコンマを足す必要がある候補を返さない", async () => {
  const text =
    'const user: { displayName: string; title: string } = { title: ""\ndi };';
  const offset = text.indexOf("\ndi") + 3;
  const incomplete = await analyzeSnippet("ts", text, offset);
  const withComma = await analyzeSnippet(
    "ts",
    text.replace('""\n', '"",\n'),
    offset + 1,
  );

  expect.soft(incomplete.suggestions).toEqual([]);
  expect(withComma.suggestions.map(({ label }) => label)).toContain(
    "displayName",
  );
});

test.each(["#", "#hi", "#hiWrong"])(
  "非公開フィールド %s を # から末尾まで置き換える",
  async (name) => {
    const before = "class Cl { #hidden = 1; other=2; method() { this.";
    const after = " } }";
    const text = before + name + after;
    const { suggestions } = await analyzeSnippet(
      "ts",
      text,
      before.length + Math.min(name.length, 3),
    );
    expect(suggestions).toEqual([
      {
        label: "#hidden",
        text: "#hidden",
        from: before.length,
        to: before.length + name.length,
      },
    ]);
  },
);
test.each(["foo'bar", "foo\\path", "foo\nbar", "foo${call()}"])(
  "引用符内でエスケープが必要な %s を名前として挿入しない",
  async (name) => {
    const text = "const obj = { " + JSON.stringify(name) + ": 1 };\nobj['fo']";
    const { suggestions } = await analyzeSnippet("ts", text, text.length - 2);
    expect(suggestions).toEqual([]);
  },
);
test.each([
  ["const n;", 7, /Missing initializer/],
  ["function f() { break; }", 15, /break/],
] as const)(
  "JavaScript の実行前に拒否される文 %s の位置を示す",
  async (text, from, pattern) => {
    const { diagnostics } = await analyzeSnippet("js", text, text.length);
    expect(diagnostics).toEqual([
      { message: expect.stringMatching(pattern), from, to: from },
    ]);
  },
);
test.each([
  ["class Cl { #hidden = 1; method() { this.", "#hid", " } }", "#hidden", 0],
  ["/** @", "param", " */function f(x){}", "param", 2],
] as const)(
  "範囲指定のない候補でも入力済みの名前を保持して二重挿入しない %s",
  async (before, name, after, completion, index) => {
    const { suggestions } = await analyzeSnippet(
      "ts",
      before + name + after,
      before.length + index,
    );
    expect(suggestions).toContainEqual({
      label: completion,
      text: completion,
      from: before.length,
      to: before.length + name.length,
    });
  },
);
test("JSDoc パラメータ名の途中では名前全体を置換する", async () => {
  const text = "/** @param size */function f(size){}";
  const { suggestions } = await analyzeSnippet("js", text, 13);
  expect(suggestions).toContainEqual({
    label: "size",
    text: "size",
    from: 11,
    to: 15,
  });
});
test("括弧の必要な演算子を混ぜた JavaScript でも診断を返す", async () => {
  const text = "const x=1; x ?? true && false;";
  const { diagnostics } = await analyzeSnippet("js", text, text.length);
  expect(diagnostics).toEqual([
    { message: expect.stringMatching(/parens/), from: 21, to: 21 },
  ]);
});
test("TypeScript でも初期化漏れと宣言だけの定数を区別する", async () => {
  const invalid = await analyzeSnippet("ts", "const n;", -1);
  expect(invalid.diagnostics).toEqual([
    { message: expect.stringMatching(/Missing initializer/), from: 7, to: 7 },
  ]);
  expect(
    (await analyzeSnippet("ts", "declare const n: number;", -1)).diagnostics,
  ).toEqual([]);
});
