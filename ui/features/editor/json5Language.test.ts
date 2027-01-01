// @vitest-environment jsdom
import { editor } from "monaco-editor/editor/editor.api.js";
import { expect, test, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { reviewLanguage } from "./languages.ts";
import { language } from "./monaco.ts";

test("エディターと差分で JSON5 のキーと一重引用符の文字列を色分けする", () => {
  const languageId = language("config/settings.JSON5");
  expect(languageId).toBe("json5");
  expect(reviewLanguage(languageId)).toBe(languageId);

  const [tokens] = editor.tokenize("{name: 'value'}", languageId);
  expect(tokens.findLast((token) => token.offset <= 1)?.type).toBe("key.json5");
  expect(tokens.findLast((token) => token.offset <= 7)?.type).toBe(
    "string.json5",
  );
  expect(language("settings.json")).toBe("json");
  expect(language("settings.jsonc")).toBe("json");
});

test("コメント、Unicode のキー、JSON5 の数値とリテラルを区別する", () => {
  const lines = [
    "{ // first\u2028 α: +0x2f,",
    "  true /* key comment */: [.5, 5., -Infinity, +NaN, null, false, 1e+2,],",
    "  \\u006b: {二: Infinity},",
    "  /* ' literal",
    '  " [ ] */ "quoted": "https://a.test/*x*/",',
    "}",
  ];
  const tokens = editor.tokenize(lines.join("\n"), language("sample.json5"));
  const cases = [
    [0, "// first", "comment"],
    [0, "α", "key"],
    [0, "+0x2f", "number"],
    [1, "true", "key"],
    [1, "/* key comment */", "comment"],
    [1, ".5", "number"],
    [1, "5.", "number"],
    [1, "-Infinity", "number"],
    [1, "+NaN", "number"],
    [1, "null", "keyword"],
    [1, "false", "keyword"],
    [1, "1e+2", "number"],
    [2, "Infinity", "number"],
    [2, "\\u006b", "key"],
    [2, "二", "key"],
    [3, "/* ' literal", "comment"],
    [4, '" [ ] */', "comment"],
    [4, '"quoted"', "key.string"],
    [4, '"https://a.test/*x*/"', "string"],
  ] as const;
  for (const [line, text, scope] of cases) {
    const offset = lines[line].indexOf(text);
    expect(offset).toBeGreaterThanOrEqual(0);
    for (let column = offset; column < offset + text.length; column++) {
      expect(
        tokens[line].findLast((token) => token.offset <= column)?.type,
        text,
      ).toBe(scope + ".json5");
    }
  }
});

test("行継続のある文字列と引用符が閉じていない入力の次の行を区別する", () => {
  const [continued, continuation, incomplete, next] = editor.tokenize(
    "'first\\\r\n// second'\r\n\"incomplete\r\n42",
    language("sample.json5"),
  );
  expect(continued[0].type).toBe("string.json5");
  expect(continuation[0].type).toBe("string.json5");
  expect(incomplete[0].type).toBe("string.json5");
  expect(next[0].type).toBe("number.json5");
});

test("エディターの括弧移動とコメント操作を JSON5 で使う", async () => {
  stubMonacoEnvironment();
  const source = "{\n  items: ['[', ']'],\n}";
  const model = editor.createModel(source, language("sample.json5"));
  const pane = editor.create(document.createElement("div"), { model });
  try {
    pane.setPosition({ lineNumber: 2, column: 10 });
    await pane.getAction("editor.action.jumpToBracket")?.run();
    expect(pane.getPosition()).toMatchObject({ lineNumber: 2, column: 19 });

    await pane.getAction("editor.action.commentLine")?.run();
    expect(model.getLineContent(2)).toBe("  // items: ['[', ']'],");
    await pane.getAction("editor.action.commentLine")?.run();
    expect(model.getValue()).toBe(source);

    pane.setSelection({
      startLineNumber: 2,
      startColumn: 3,
      endLineNumber: 2,
      endColumn: 21,
    });
    await pane.getAction("editor.action.blockComment")?.run();
    expect(model.getLineContent(2)).toBe("  /* items: ['[', ']'], */");
    await pane.getAction("editor.action.blockComment")?.run();
    expect(model.getValue()).toBe(source);
  } finally {
    pane.dispose();
    model.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test.each(["{' } ': 1}", '{" } ": 1}'])(
  "引用符付きのキーにある閉じ括弧を読み飛ばして外側の括弧へ移動する (%s)",
  async (source) => {
    stubMonacoEnvironment();
    const model = editor.createModel(source, language("sample.json5"));
    const pane = editor.create(document.createElement("div"), { model });
    try {
      editor.colorizeModelLine(model, 1);
      pane.setPosition({ lineNumber: 1, column: 1 });
      await pane.getAction("editor.action.jumpToBracket")?.run();
      expect(pane.getPosition()).toMatchObject({ lineNumber: 1, column: 10 });
      expect(model.getValue()).toBe(source);
    } finally {
      pane.dispose();
      model.dispose();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  },
);

test.each([
  ["複数行コメント", "/*", "*/", "comment.json5"],
  ["行継続された文字列", "'\\", "'", "string.json5"],
])("%s を含む長大行の次から色分けを再開する", (_kind, open, close, scope) => {
  const source = [open, "x".repeat(20_000 - close.length) + close, "42"].join(
    "\n",
  );
  const [, longLine, next] = editor.tokenize(source, language("sample.json5"));
  expect(longLine.map((token) => token.type)).toEqual([scope]);
  expect(next[0].type).toBe("number.json5");
});

test("長いコメントの終端を解析して外側のオブジェクトの色に戻る", () => {
  const source = ["{/*", "x".repeat(19_997) + "*/", "key: 1}"].join("\n");
  const [, comment, next] = editor.tokenize(source, language("sample.json5"));
  expect(comment[0].type).toBe("comment.json5");
  expect(next[0].type).toBe("key.json5");
});

test("極端に深い入れ子で色分けを打ち切っても次の行を色分けする", () => {
  const [nested, next] = editor.tokenize(
    "{".repeat(1_000) + "\n42",
    language("sample.json5"),
  );
  expect(nested.every((token) => token.type === "")).toBe(true);
  expect(next[0].type).toBe("number.json5");
});

test("長大な文字列の次のプロパティをキーとして色分けする", () => {
  const source = [
    "{",
    " before: 1,",
    " long: '" + "x".repeat(20_000) + "',",
    " after: 2,",
    "}",
  ].join("\n");
  const [, , longLine, after] = editor.tokenize(
    source,
    language("sample.json5"),
  );
  expect(longLine.some((token) => token.type === "string.json5")).toBe(true);
  expect(after.findLast((token) => token.offset <= 1)?.type).toBe("key.json5");
});

test("長大行の次にあるコメント内の閉じ括弧を無視し、終端後のキーを色分けする", () => {
  const source = [
    "{",
    " /*",
    "x".repeat(20_000),
    "  } bogusTokens: 1337",
    " */",
    " next: 3,",
    "}",
  ].join("\n");
  const [, , longLine, insideComment, , after] = editor.tokenize(
    source,
    language("sample.json5"),
  );
  expect(longLine.map((token) => token.type)).toEqual(["comment.json5"]);
  expect(insideComment.map((token) => token.type)).toEqual(["comment.json5"]);
  expect(after.findLast((token) => token.offset <= 1)?.type).toBe("key.json5");
});

test("長大な行の文字列にある閉じ括弧を読み飛ばして外側の括弧へ移動する", async () => {
  stubMonacoEnvironment();
  const source = "{\n data: '}fakeInsideString " + "x".repeat(20_000) + "',\n}";
  const model = editor.createModel(source, language("sample.json5"));
  const pane = editor.create(document.createElement("div"), { model });
  try {
    editor.colorizeModelLine(model, 3);
    pane.setPosition({ lineNumber: 1, column: 1 });
    await pane.getAction("editor.action.jumpToBracket")?.run();
    expect(pane.getPosition()).toMatchObject({ lineNumber: 3, column: 1 });
  } finally {
    pane.dispose();
    model.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test("トークン数の上限に達した行でもコンテナーの状態を次の行へ引き継ぐ", () => {
  const source = [
    "{",
    " many: [" + "0,".repeat(10_100) + "0],",
    " next: 3,",
    "}",
  ];
  const [, capped, next] = editor.tokenize(
    source.join("\n"),
    language("sample.json5"),
  );
  expect(capped).toHaveLength(20_001);
  expect(capped.at(-1)?.type).toBe("source.regexp.json5");
  expect(next.findLast((token) => token.offset <= 1)?.type).toBe("key.json5");
});
