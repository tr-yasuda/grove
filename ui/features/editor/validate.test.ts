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
