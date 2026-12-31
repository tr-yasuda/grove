import { expect, test } from "vitest";
import { markdownSnippetFence } from "./markdownSnippetFence.ts";

test("文書直下の JavaScript フェンスから原稿上の本文範囲を返す", () => {
  const source = "# 例\n\n```js\nconst value = 1;\n```\n";
  expect(markdownSnippetFence(source, 17)).toMatchObject({
    language: "js",
    text: "const value = 1;",
    start: 11,
    end: 27,
    offset: 6,
  });
});

test.each([
  ["javascript", "js"],
  ["ts", "ts"],
  ["typescript example-title", "ts"],
  ["JS\tlinenums", "js"],
] as const)("フェンスの言語情報 %s から %s を選ぶ", (info, language) => {
  const fence = "  ~~~~\t" + info + "\n";
  const body = "   const value = 1;\n  ~~~\n    ~~~~~\n~~~ info";
  const source = fence + body + "\n ~~~~~\t \n外側";
  expect(markdownSnippetFence(source, fence.length + 3)).toMatchObject({
    language,
    text: " const value = 1;\n~~~\n  ~~~~~\n~~~ info",
    start: fence.length,
    end: fence.length + body.length,
    offset: 1,
  });
});

test.each([
  ["箇条書き", "- 項目\n  ```js\n  const nested = 1;\n  ```"],
  ["同じ行から始まる箇条書き", "- ```js\n  const nested = 1;\n  ```"],
  ["引用", "> ```js\n> const nested = 1;\n> ```"],
  ["コードブロック内", "    ```js\n    const nested = 1;\n    ```"],
  ["HTML コメント", "<!--\n```js\nconst nested = 1;\n```\n-->"],
  ["言語未指定", "```\nconst nested = 1;\n```"],
  ["未対応の言語", "```yaml\nconst nested = 1;\n```"],
  ["言語名の接頭辞だけが一致", "```typescript-react\nconst nested = 1;\n```"],
  ["閉じフェンスがない", "````js\nconst nested = 1;\n\n"],
  ["閉じフェンスが短い", "````js\nconst nested = 1;\n```"],
  ["閉じフェンスの記号が異なる", "```js\nconst nested = 1;\n~~~"],
  ["閉じフェンスに情報がある", "```js\nconst nested = 1;\n```js"],
] as const)("%s にあるコード例は対象にしない", (_label, source) => {
  expect(
    markdownSnippetFence(source, source.indexOf("nested")),
  ).toBeUndefined();
});

test("本文の行末は対象にし、開始行・閉じ行・通常の文章は対象にしない", () => {
  const source = "前\n```js\nconst value = 1;\n  ```\n後";
  const start = source.indexOf("const");
  const end = source.indexOf("\n  ```");
  expect(markdownSnippetFence(source, start)).toMatchObject({
    start,
    end,
    offset: 0,
  });
  expect(markdownSnippetFence(source, end)).toMatchObject({
    start,
    end,
    offset: 16,
  });
  for (const offset of [0, 2, start - 1, end + 1, end + 3, source.length - 1]) {
    expect(markdownSnippetFence(source, offset)).toBeUndefined();
  }
});

test("本文が空の行であれば補完でき、本文行がなければ閉じ行を対象にしない", () => {
  expect(markdownSnippetFence("```ts\n\n```", 6)).toMatchObject({
    language: "ts",
    text: "\n",
    start: 6,
    end: 6,
    offset: 0,
  });
  expect(markdownSnippetFence("```ts\n```", 6)).toBeUndefined();
});

test("原稿上の位置として有効な整数だけを受け付ける", () => {
  const source = "```js\nconst value = 1;\n```";
  for (const offset of [NaN, Infinity, -1, 8.5, source.length + 1]) {
    expect(markdownSnippetFence(source, offset)).toBeUndefined();
  }
});

test("BOM と異なる改行形式を含む原稿から、同じ本文のフェンスを位置で区別する", () => {
  const source =
    "\uFEFF````ts\r\nconst value = '🌱';\r````\n\r\n" +
    "## 🌲\r````ts\r\nconst value = '🌱';\r\n`````\n";
  const text = "const value = '🌱';";
  expect(markdownSnippetFence(source, 25)).toMatchObject({
    language: "ts",
    text,
    start: 9,
    end: 28,
    offset: 16,
  });
  expect(markdownSnippetFence(source, 65)).toMatchObject({
    language: "ts",
    text,
    start: 50,
    end: 69,
    offset: 15,
  });
});

test("解析するコードでは改行を正規化し、原稿の CRLF とタブの位置を保つ", () => {
  const fence = "```js\r\n";
  const text = "// 🌱\r\n\tconsole.log(1);\r\n";
  const source = fence + text + "\r\n```";
  const snippet = markdownSnippetFence(source, fence.length + text.length);
  expect(snippet).toMatchObject({
    language: "js",
    text: "// 🌱\n\tconsole.log(1);\n\n",
    start: fence.length,
    end: fence.length + text.length,
    offset: text.length - 2,
  });
  expect(snippet?.sourceRange(6, 14)).toEqual({ from: 7, to: 15 });
  expect(snippet?.sourceRange(5, 6)).toEqual({ from: 5, to: 7 });
  expect(snippet?.sourceRange(24, 24)).toEqual({
    from: text.length,
    to: text.length,
  });
  expect(
    markdownSnippetFence(source, fence.length + text.length + 1),
  ).toBeUndefined();
});

test("テンプレートリテラルの内側も字下げを補正し、原稿のタブと削られた空白へ位置を戻す", () => {
  const opening = "  ~~~~js\n";
  const body = "  `あ\n 一\r\n\t🌱`";
  const source = opening + body + "\n  ~~~~";
  const snippet = markdownSnippetFence(source, opening.length + 10);

  expect(snippet).toMatchObject({ text: "`あ\n一\n  🌱`", offset: 7 });
  expect(snippet?.sourceRange(0, 3)).toEqual({ from: 2, to: 5 });
  expect(snippet?.sourceRange(3, 4)).toEqual({ from: 6, to: 7 });
  expect(snippet?.sourceRange(5, 7)).toEqual({ from: 9, to: 10 });
  expect(snippet?.sourceRange(7, 9)).toEqual({ from: 10, to: 12 });
});

test.each([
  "\uFEFF---\r\nexample: |\r\n  ```js\r\n  const hidden = 1;\r\n  ```\r\nnotes: |\r\n  ```\r\n...\r\n",
  '+++\nexample = """\n```js\nconst hidden = 1;\n```\n"""\n+++\n',
])(
  "先頭の設定データ内を除外し、その後の Markdown から対象を選ぶ",
  (metadata) => {
    const source = metadata + "```ts\nconst visible = 2;\n```";
    expect(
      markdownSnippetFence(source, source.indexOf("hidden")),
    ).toBeUndefined();
    expect(
      markdownSnippetFence(source, source.indexOf("visible")),
    ).toMatchObject({
      language: "ts",
      text: "const visible = 2;",
      start: metadata.length + 6,
      end: metadata.length + 24,
      offset: 6,
    });
  },
);

test("表の解析上限に達した原稿では呼び出し元に失敗を返す", () => {
  const cellRow = "| text ".repeat(100) + "|\n";
  const delimiterRow = "| --- ".repeat(100) + "|\n";
  const source =
    cellRow +
    delimiterRow +
    cellRow.repeat(100) +
    "\n```js\nconst value = 1;\n```";
  expect(() => markdownSnippetFence(source, source.indexOf("const"))).toThrow(
    RangeError,
  );
});
test.each(["# Section", "手順を実行します。", "## Notes\n\n- 手順"])(
  "先頭の水平線の後に %s とコード例がある場合も対象にする",
  (heading) => {
    const source = "---\n\n" + heading + "\n\n```ts\nconst x = ;\n```\n\n---\n";
    expect(
      markdownSnippetFence(source, source.indexOf("const"))?.language,
    ).toBe("ts");
  },
);
