import { expect, it } from "vitest";
import { planMarkdownCodeBlock } from "./markdownCodeBlock.ts";

it("段落の間の空行に言語付きのコードブロックを作り、本文行にカーソルを置く", () => {
  expect(
    planMarkdownCodeBlock({
      text: "説明\n\n続き",
      start: 3,
      end: 3,
      language: "ts",
    }),
  ).toEqual({
    kind: "edit",
    from: 3,
    to: 3,
    replacement: "```ts\n\n```",
    cursor: 9,
  });
});

it("選択の両端を行にそろえ、次行先頭で終わる選択は次行を囲まない", () => {
  const text = "前\n\n  echo 1\n\techo 2\n# 後";
  expect(
    planMarkdownCodeBlock({
      text,
      start: text.indexOf("echo 1"),
      end: text.indexOf("\n# 後") + 1,
      language: "sh",
    }),
  ).toEqual({
    kind: "edit",
    from: 3,
    to: text.indexOf("\n# 後"),
    replacement: "```sh\n  echo 1\n\techo 2\n```",
    cursor: 9,
  });
});

it("文書末尾の空白のある行に挿入し、CRLF を保つ", () => {
  expect(
    planMarkdownCodeBlock({
      text: "前\r\n \t",
      start: 4,
      end: 4,
      language: "",
    }),
  ).toEqual({
    kind: "edit",
    from: 3,
    to: 5,
    replacement: "```\r\n\r\n```",
    cursor: 8,
  });
});

it("本文中にある三連バッククォートを囲える長さを選ぶ", () => {
  const text = "```sh\necho 1\n```\n\n# 次の段落";
  expect(
    planMarkdownCodeBlock({
      text,
      start: 0,
      end: text.indexOf("\n\n"),
      language: "md",
    }),
  ).toEqual({
    kind: "edit",
    from: 0,
    to: text.indexOf("\n\n"),
    replacement: "````md\n```sh\necho 1\n```\n````",
    cursor: 7,
  });
});

it.each([
  ["段落途中", "一行目\n二¦行¦目"],
  ["空行に見えるリスト内", "- 項目\n¦\n  続き"],
  ["表の途中", "| A |\n| --- |\n| ¦B¦ |"],
  ["閉じた既存コードブロックの本文", "```\n¦echo 1¦\n```"],
  ["閉じていない既存コードブロック内", "```\necho 1\n\n¦"],
  ["空白の本文が続く未完のフェンス", "¦```¦\n  "],
  ["フロントマター", "---\n¦title: 記録¦\n---\n# 本文"],
  ["フロントマター全体", "¦---\ntitle: 記録\n---¦\n\n# 本文"],
  ["空選択の本文", "消¦さない"],
  ["離れたリンクの参照定義", "[手順][ref]\n\n¦[ref]: /guide¦\n"],
  ["HTMLの開始タグで装飾される別段落", "¦文字 <i>斜体¦\n\n後続の段落"],
])("%sでは原稿を変えない", (_case, marked) => {
  const start = marked.indexOf("¦");
  const end = marked.indexOf("¦", start + 1);
  const text = marked.replaceAll("¦", "");
  expect(
    planMarkdownCodeBlock({
      text,
      start,
      end: end < 0 ? start : end - 1,
      language: "",
    }),
  ).toEqual({ kind: "outside" });
});

it("閉じ記号や改行を言語名に指定できない", () => {
  for (const language of ["ts\n```", "shell command", "x".repeat(65)]) {
    expect(
      planMarkdownCodeBlock({ text: "", start: 0, end: 0, language }),
    ).toEqual({
      kind: "language",
    });
  }
});

it("編集後に原稿が上限を超えるときも編集しない", () => {
  const text = "a".repeat(512 * 1024 - 2) + "\n\n";
  expect(
    planMarkdownCodeBlock({
      text,
      start: text.length,
      end: text.length,
      language: "",
    }),
  ).toEqual({ kind: "limit" });
});

it("離れた参照リンクと HTML コメントを残し、選択したコードを囲む", () => {
  const text = "<!-- メモ -->\n\n[手順][ref]\n\n[ref]: /guide\n\ncall();";
  const from = text.indexOf("call();");
  expect(
    planMarkdownCodeBlock({
      text,
      start: from,
      end: text.length,
      language: "c#",
    }),
  ).toEqual({
    kind: "edit",
    from,
    to: text.length,
    replacement: "```c#\ncall();\n```",
    cursor: from + 6,
  });
});
it("水平線の間のコードを YAML 設定として扱わない", () => {
  const text = "---\n\ncall();\n\n---\n";
  expect(
    planMarkdownCodeBlock({ text, start: 5, end: 12, language: "js" }),
  ).toEqual({
    kind: "edit",
    from: 5,
    to: 12,
    replacement: "```js\ncall();\n```",
    cursor: 11,
  });
});
it("Monaco が BOM を除いた後の先頭のゼロ幅文字はコード本文に含める", () => {
  expect(
    planMarkdownCodeBlock({
      text: "\uFEFFcall();",
      start: 0,
      end: 8,
      language: "ts",
    }),
  ).toEqual({
    kind: "edit",
    from: 0,
    to: 8,
    cursor: 6,
    replacement: "```ts\n\uFEFFcall();\n```",
  });
});
it("原稿外の選択や巨大な表で、別の行を囲まない", () => {
  const text = [
    "a|".repeat(101),
    "-|".repeat(101),
    ...Array<string>(100).fill("b|"),
  ].join("\n");
  expect(
    planMarkdownCodeBlock({
      text,
      start: 0,
      end: text.length + 1,
      language: "",
    }),
  ).toEqual({ kind: "outside" });
  expect(
    planMarkdownCodeBlock({ text, start: 0, end: text.length, language: "" }),
  ).toEqual({ kind: "limit" });
});
