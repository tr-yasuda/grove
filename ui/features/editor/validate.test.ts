import { expect, it, vi } from "vitest";
import * as toml from "smol-toml";
import * as yaml from "yaml";
import { checkDocument } from "./validate.ts";

vi.mock("smol-toml", { spy: true });
vi.mock("yaml", { spy: true });

it("TOMLの構文エラーを実際に誤記した行と列に表示し、修正すると消える", () => {
  const path = "設定.toml";
  const invalid = 'title = "店頭"\ncount = !\n';
  expect(checkDocument(path, invalid)).toEqual([
    { line: 2, column: 9, message: expect.stringContaining("invalid value") },
  ]);
  expect(checkDocument(path, invalid.replace("!", "10"))).toEqual([]);
});

it("YAML の複数文書を検査し、各文書のエラーと警告をファイル内の位置で返す", () => {
  const source =
    "valid: text\n---\ncount: 1\ncount: 2\n---\nvalue: !unknown text\n";
  expect(checkDocument("config.YML", source)).toEqual([
    {
      line: 4,
      column: 1,
      message: expect.stringContaining("Map keys must be unique"),
    },
    {
      line: 6,
      column: 8,
      message: expect.stringContaining("Unresolved tag: !unknown"),
    },
  ]);
  expect(
    checkDocument(
      "config.YML",
      "valid: text\n---\ncount: 2\n---\nvalue: text\n",
    ),
  ).toEqual([]);
});

it.each(["xml", "xsd", "xsl", "svg", "pom"])(
  "拡張子 %s の XML で閉じタグを直すと診断が消える",
  (extension) => {
    const path = `config.${extension}`;
    const text = "<root>\n  <item></wrong>\n</root>";
    expect(checkDocument(path, text)).toEqual([
      {
        line: 2,
        column: 9,
        message: expect.stringContaining("Expected closing tag 'item'"),
      },
    ]);
    expect(checkDocument(path, text.replace("wrong", "item"))).toEqual([]);
  },
);

it("対応外のファイルを構文エラーとして報告しない", () => {
  expect(checkDocument("notes.txt", "<root>\nvalue: !\n")).toEqual([]);
});

it.each([
  ["絵文字の直後", "{'顔😀': @}", 1, 9, 10],
  ["不正な絵文字全体", "{'顔😀': 🦄}", 1, 9, 11],
  ["文字列内の改行", "{value:'abc\nnext'}", 1, 12, 12],
  ["CRLF と CR の混在", "{\r\nvalue: 1,\rkey: @}", 3, 6, 7],
  ["末尾の空行", "{value:\n", 2, 1, 1],
  ["空の本文", "", 1, 1, 1],
] as const)(
  "JSON5 の %s にあるエラーを UTF-16 の正しい範囲へ対応づける",
  (_, text, line, column, endColumn) => {
    expect(checkDocument("settings.json5", text)).toEqual([
      { line, column, endColumn, message: expect.stringContaining("JSON5") },
    ]);
  },
);

it("YAML の解析器から行・列のない診断が届いたときもメッセージを返す", () => {
  const text = "value: !unknown text\n";
  const documents = yaml.parseAllDocuments(text, { prettyErrors: false });
  expect(documents[0]?.warnings[0]?.linePos).toBeUndefined();
  vi.mocked(yaml.parseAllDocuments).mockReturnValueOnce(documents);

  expect(checkDocument("config.yaml", text)).toEqual([
    {
      line: 1,
      column: 1,
      message: expect.stringContaining("Unresolved tag: !unknown"),
    },
  ]);
});

it("TOML の解析器が失敗したら構文エラーの位置を付けずに呼び出し元へ伝える", () => {
  const failure = new RangeError("解析結果を組み立てられません");
  vi.mocked(toml.parse).mockImplementationOnce(() => {
    throw failure;
  });
  expect(() => checkDocument("config.toml", "name = 'Grove'\n")).toThrow(
    failure,
  );
});

it("JSON5 の文字列に含まれる区切り文字ごとに警告を出さず、診断後も警告を表示できる", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const quoted = "'a\u2028\u2029b'";
    expect(checkDocument("config.json5", quoted)).toEqual([]);
    expect(checkDocument("config.json5", quoted + "@")).toMatchObject([
      { column: 7 },
    ]);
    expect(warn).toHaveBeenCalledTimes(2);
    // oxlint-disable-next-line no-console -- The worker must restore the original warning handler on syntax errors.
    expect(console.warn).toBe(warn);
  } finally {
    warn.mockRestore();
  }
});
