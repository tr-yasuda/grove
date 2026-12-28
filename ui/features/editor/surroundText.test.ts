import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { surroundText } from "./surroundText.ts";

function wrap(
  markedSource: string,
  input = "ready",
  mode: "if" | "finally" = "if",
  path = "work.js",
) {
  const start = markedSource.indexOf("⟦");
  const end = markedSource.indexOf("⟧") - 1;
  const source = markedSource.replace("⟦", "").replace("⟧", "");
  return surroundText({
    source,
    start,
    end,
    input,
    mode,
    path,
    eol: source.includes("\r\n") ? "\r\n" : "\n",
    indent: "  ",
  });
}

it.each([
  "⟦const value = calculate();⟧\nconsume(value);",
  "⟦function run() {}⟧\nrun();",
  "⟦import { start } from './start';⟧\nstart();",
  "⟦class Result {}⟧\nnew Result();",
  "⟦type Value = number;⟧\nconst value: Value = 3;",
])("%s の宣言のスコープを変えない", (selection) => {
  expect(wrap(selection, "ready", "if", "work.ts")).toEqual({
    kind: "declaration",
  });
});

it.each([
  "send(⟦value⟧);",
  "if (ready) ⟦send(value);⟧",
  "function send() {\n⟦  consume();\n}\nreport();⟧",
  "⟦send();⟧ report();",
  "⟦// コメントだけ⟧\nreport();",
  '⟦"use strict";⟧\nreport();',
])("%s は選べる文の範囲から外れる", (selection) => {
  expect(wrap(selection)).toEqual({ kind: "selection" });
});

it("複数行のテンプレート値と CRLF を維持しながら文を囲む", () => {
  expect(
    wrap("function run() {\r\n⟦  send(`1\r\n2\r\n`);\r\n  report();\r\n⟧}\r\n"),
  ).toEqual({
    kind: "ready",
    replacement:
      "function run() {\r\n  if (ready) {\r\n    send(`1\r\n2\r\n`);\r\n    report();\r\n  }\r\n}\r\n",
  });
});

it("JSX の子テキストを変えず、囲むための行だけを加える", () => {
  expect(
    wrap("⟦render(<p>last\n  line</p>);⟧", "ready", "if", "work.tsx"),
  ).toEqual({
    kind: "ready",
    replacement: "if (ready) {\n  render(<p>last\n  line</p>);\n}",
  });
});

it("選択した文の例外が finally の後で呼び出し元に伝わる", () => {
  const expected = "try {\n  fail();\n} finally {\n  release();\n}\n";
  expect(wrap("⟦fail();\n⟧", "release();", "finally")).toEqual({
    kind: "ready",
    replacement: expected,
  });
  const failure = Error("task failed");
  const releases: string[] = [];
  expect(() =>
    runInNewContext(expected, {
      fail() {
        throw failure;
      },
      release() {
        releases.push("released");
      },
    }),
  ).toThrow(failure);
  expect(releases).toEqual(["released"]);
});

it.each(["", "// 改行だけでは後処理にならない", "} another(); {", "return;"])(
  "%s は後処理として適用しない",
  (cleanup) => {
    expect(wrap("⟦fail();⟧", cleanup, "finally")).toEqual({ kind: "input" });
  },
);

it("既存ファイルの構文が壊れているときは適用を止める", () => {
  expect(wrap("function broken(\n⟦report();⟧\n")).toEqual({ kind: "source" });
});

it("文字の多いファイルを解析する前に止める", () => {
  expect(wrap("⟦report();⟧\n//" + "a".repeat(131_072))).toEqual({
    kind: "sourceLimit",
  });
});

it("選択が空なら囲む文を推測しない", () => {
  expect(wrap("⟦⟧report();\n")).toEqual({ kind: "selection" });
});

it("条件式から別の文を注入する入力を拒否する", () => {
  expect(wrap("⟦send();⟧\n", "ready) {} extra(); if (ready")).toEqual({
    kind: "input",
  });
});

it("条件式の await を元の async 関数の中で解析する", () => {
  expect(
    wrap("async function report() {\n  ⟦publish();⟧\n}", "await available()"),
  ).toEqual({
    kind: "ready",
    replacement:
      "async function report() {\n  if (await available()) {\n    publish();\n  }\n}",
  });
});

it("文と一緒に選んだコメントは囲み込みの中に残す", () => {
  expect(wrap("⟦// 次の行について\nreport(); // 報告する⟧\nnext();\n")).toEqual(
    {
      kind: "ready",
      replacement:
        "if (ready) {\n  // 次の行について\n  report(); // 報告する\n}\nnext();\n",
    },
  );
});

it("複数行コメントの途中から選択してもコメントを分割しない", () => {
  expect(
    wrap("/* start\n⟦end */\nreport();⟧", "release();", "finally"),
  ).toEqual({ kind: "selection" });
});

it.each(["if", "finally"] as const)(
  "CommonJS のファイルを %s で囲んでもモジュールとして再分類しない",
  (mode) => {
    expect(
      wrap(
        "⟦open();⟧\nmodule.exports = {};",
        "await release()",
        mode,
        "work.cjs",
      ),
    ).toEqual({ kind: "input" });
  },
);

it("後処理の super とプライベートフィールドを元のクラスで解析する", () => {
  expect(
    wrap(
      "class Child extends Parent {\n  #socket;\n  run() {\n    ⟦read();⟧\n  }\n}",
      "super.close();\nthis.#socket.close();",
      "finally",
    ),
  ).toEqual({
    kind: "ready",
    replacement:
      "class Child extends Parent {\n  #socket;\n  run() {\n    try {\n      read();\n    } finally {\n      super.close();\n      this.#socket.close();\n    }\n  }\n}",
  });
});

it("finally の return が元の関数の終了や例外を上書きしないようにする", () => {
  expect(
    wrap(
      "function run() {\n  ⟦read();⟧\n}",
      "if (stopped) { return; }",
      "finally",
    ),
  ).toEqual({ kind: "input" });
});

it("選択外の次行向け注釈を囲み行に付け替えない", () => {
  expect(
    wrap(
      "// @ts-expect-error\n// 理由\n⟦limit(true);⟧\nnext();\n",
      "ready",
      "if",
      "work.ts",
    ),
  ).toEqual({ kind: "directive" });
  expect(
    wrap("⟦// @ts-expect-error\nlimit(true);⟧", "ready", "if", "work.ts"),
  ).toEqual({
    kind: "ready",
    replacement: "if (ready) {\n  // @ts-expect-error\n  limit(true);\n}",
  });
});

it("ラベル付き関数宣言を別のブロックへ動かさない", () => {
  expect(
    wrap(
      "function access() {\n  ⟦registration: function handler() { return 'ran'; }⟧\n  return handler();\n}",
      "typeof handler === 'function'",
    ),
  ).toEqual({ kind: "declaration" });
});

it("既存の TypeScript デコレーターを含むクラスの中で文を囲む", () => {
  expect(
    wrap(
      "@Component\nclass Entry {\n  constructor(@Inject(token) value: string) {\n    ⟦open(value);⟧\n  }\n}",
      "ready",
      "if",
      "component.ts",
    ),
  ).toEqual({
    kind: "ready",
    replacement:
      "@Component\nclass Entry {\n  constructor(@Inject(token) value: string) {\n    if (ready) {\n      open(value);\n    }\n  }\n}",
  });
});

it("ファイル先頭の型検査指示をブロック内へ移さない", () => {
  expect(
    wrap("⟦// @ts-nocheck\n(1).invalid();⟧", "ready", "if", "work.ts"),
  ).toEqual({ kind: "fileDirective" });
});

it.each(["class Entry {\n  static", "namespace Entry"])(
  "%s のブロックにある完全な文を囲む",
  (header) => {
    const hasClass = header.startsWith("class");
    const indent = hasClass ? "    " : "  ";
    const ending = hasClass ? "  }\n}" : "}";
    expect(
      wrap(
        `${header} {\n${indent}⟦open();⟧\n${ending}`,
        "ready",
        "if",
        "work.ts",
      ),
    ).toEqual({
      kind: "ready",
      replacement: `${header} {\n${indent}if (ready) {\n${indent}  open();\n${indent}}\n${ending}`,
    });
  },
);

it.each(["@ts-expect-error", "eslint-disable-next-line", "prettier-ignore"])(
  "後続の文に付いた %s を選んだ文のあとへ移さない",
  (directive) => {
    expect(
      wrap(
        `⟦work();\n// ${directive}⟧\n(42).missing();`,
        "ready",
        "if",
        "work.ts",
      ),
    ).toEqual({ kind: "trailingDirective" });
  },
);

it.each([
  '/// <reference path="./types.d.ts" />',
  "/** @jsxImportSource preact */",
])("ファイル先頭の %s を選んでも移動しない", (directive) => {
  expect(wrap(`⟦${directive}\nwork();⟧`, "ready", "if", "work.tsx")).toEqual({
    kind: "fileDirective",
  });
});

it("CommonJS の TypeScript で既存の import を保ち、トップレベルの await は追加しない", () => {
  const original = 'import { open } from "./file.cjs";\n⟦open();⟧';
  expect(wrap(original, "ready", "if", "work.cts")).toEqual({
    kind: "ready",
    replacement:
      'import { open } from "./file.cjs";\nif (ready) {\n  open();\n}',
  });
  expect(wrap(original, "await ready()", "if", "work.cts")).toEqual({
    kind: "input",
  });
  expect(
    wrap(
      original,
      'import { other } from "./other.cjs";',
      "finally",
      "work.cts",
    ),
  ).toEqual({ kind: "input" });
});

it("余分な括弧で後処理の文が finally の外へ出る貼り付けを拒否する", () => {
  expect(
    wrap(
      "⟦work();⟧\ntail();",
      "release();\n}\nreport();\nif (ready) {",
      "finally",
    ),
  ).toEqual({ kind: "input" });
});

it("条件式または後処理が入力上限を超えたときは構文エラーと区別する", () => {
  expect(wrap("⟦work();⟧", "a".repeat(8193))).toEqual({ kind: "inputLimit" });
});

it("標準デコレーターと auto-accessor がある TypeScript の文を囲む", () => {
  expect(
    wrap(
      "export @sealed class Data { accessor value = 1; }\n⟦report();⟧",
      "ready",
      "if",
      "work.ts",
    ),
  ).toEqual({
    kind: "ready",
    replacement:
      "export @sealed class Data { accessor value = 1; }\nif (ready) {\n  report();\n}",
  });
});
