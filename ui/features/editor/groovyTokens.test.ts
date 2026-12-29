import { expect, it } from "vitest";
import { groovyTokens } from "./groovyTokens.ts";

type ExpectedSpan = readonly [text: string, scopes: string];

function colorMismatches(...lines: (ExpectedSpan | string)[][]) {
  const mismatches = [];
  let state = groovyTokens.getInitialState();
  for (const parts of lines) {
    const source = parts
      .map((part) => (typeof part === "string" ? part : part[0]))
      .join("");
    const { tokens, endState } = groovyTokens.tokenize(source, state);
    let startIndex = 0;
    for (const part of parts) {
      const [text, scopes] = typeof part === "string" ? [part, ""] : part;
      const following = startIndex + text.length;
      const actual = Array.from(
        { length: text.length },
        (_, column) =>
          tokens.findLast((token) => token.startIndex <= startIndex + column)
            ?.scopes ?? "",
      );
      if (actual.some((scope) => scope !== scopes))
        mismatches.push({ source, startIndex, text, expected: scopes, actual });
      startIndex = following;
    }
    state = endState;
  }
  return mismatches;
}

it("三重引用符と複数行コメントの終端から Groovy のコードに戻る", () => {
  expect(
    colorMismatches(
      [["#!/usr/bin/env groovy", "comment"]],
      [["trait", "keyword"], " Greeting {", ["// line", "comment"]],
      [["def", "keyword"], " text = ", ["'''start", "string"]],
      [["/* literal */ $name '' quotes", "string"]],
      [
        ["tail''''", "string"],
        "; ",
        ["def", "keyword"],
        " amount = ",
        ["0x1.fp7", "number"],
      ],
      [["/** comment with quotes '''", "comment"]],
      [
        ["end */", "comment"],
        " ",
        ["return", "keyword"],
        " ",
        ["3_000G", "number"],
      ],
      ["}"],
    ),
  ).toEqual([]);
});

it("未完成の一重引用符と二重引用符は次の行を文字列にしない", () => {
  expect(
    colorMismatches(
      [["def", "keyword"], " first = ", ["'missing", "string"]],
      [["def", "keyword"], " second = ", ['"missing', "string"]],
      [
        ["def", "keyword"],
        " third = ",
        ["0b1_10L", "number"],
        " + ",
        [".75e-2G", "number"],
      ],
      [["def", "keyword"], " fourth = ", ["'left\\", "string"]],
      [
        ["right'", "string"],
        "; ",
        ["def", "keyword"],
        " after = ",
        ["42", "number"],
      ],
    ),
  ).toEqual([]);
});

it("直前のトークンと括弧内の改行から除算、コメント、slashy 文字列を識別する", () => {
  expect(
    colorMismatches(
      [
        ["def", "keyword"],
        " count = (",
        ["42", "number"],
        " ",
        ["// division follows", "comment"],
      ],
      ["/ ", ["7", "number"], " / ", ["2", "number"], ")"],
      [
        ["def", "keyword"],
        " counts = [",
        ["42", "number"],
        " ",
        ["/* notes", "comment"],
      ],
      [
        ["end */", "comment"],
        " / ",
        ["7", "number"],
        " / ",
        ["2", "number"],
        "]",
      ],
      [
        ["def", "keyword"],
        " ratio = (count) / ",
        ["2", "number"],
        " / ",
        ["3", "number"],
      ],
      [["def", "keyword"], " change = count++ / ", ["2", "number"]],
      ["count /= ", ["2", "number"]],
      [["def", "keyword"], " check = count ==~ ", ["/=value", "string"]],
      [["path\\/part/", "string"], " ", ["// pattern finished", "comment"]],
      [
        ["def", "keyword"],
        " range = ",
        ["1", "number"],
        "..<",
        ["3", "number"],
      ],
      [["def", "keyword"], " result = count \\"],
      ["/ ", ["2", "number"], " / ", ["3", "number"]],
      [["/at-new-statement/", "string"]],
    ),
  ).toEqual([]);
});

it("複数行の GString が補間、入れ子の文字列、補間後の本文をそれぞれ色分けする", () => {
  expect(
    colorMismatches(
      [
        ["def", "keyword"],
        " text = ",
        ['"""before \\$literal ', "string"],
        ["$名前.size", "variable"],
        [" ", "string"],
        ["${", "variable"],
        "[key: { ->",
      ],
      [
        "  ",
        ["return", "keyword"],
        " ",
        ['"inner ', "string"],
        ["${", "variable"],
        ["7", "number"],
        " / ",
        ["2", "number"],
        ["}", "variable"],
        ['"', "string"],
      ],
      [
        "}].key()",
        ["}", "variable"],
        [' after """', "string"],
        "; ",
        ["def", "keyword"],
        " tail = ",
        ["2", "number"],
      ],
      [
        ["def", "keyword"],
        " slashy = ",
        ["/path\\/$5 ", "string"],
        ["$name", "variable"],
        [" tail/", "string"],
      ],
      [
        ["def", "keyword"],
        " dollars = ",
        ["$/cost $$5 $$name $/ and $/$$ ", "string"],
        ["$user.name", "variable"],
      ],
      [
        ["continued ", "string"],
        ["${", "variable"],
        " map[",
        ["'key'", "string"],
        "] ",
        ["}", "variable"],
        [" /$", "string"],
      ],
      [["def", "keyword"], " next = ", ["true", "keyword"]],
    ),
  ).toEqual([]);
});

it("再色分け時に同じ状態を再利用し、文字列や括弧の境界の編集を後続行へ伝える", () => {
  const start = groovyTokens.getInitialState();
  const open = (line: string) => groovyTokens.tokenize(line, start).endState;
  const nested = open('def first = (["""');
  const equivalent = open('def renamed = (["""');
  expect(nested.clone().equals(equivalent)).toBe(true);
  expect(nested.equals(open('def first = {["""'))).toBe(false);
  expect(nested.equals(open('def first = ["""'))).toBe(false);
  expect(nested.equals(open('def first = (["""closed"""'))).toBe(false);
  expect(open("def first = (42").equals(open("def first = (42 +"))).toBe(false);
  expect(start.equals(open(""))).toBe(false);

  const following = groovyTokens.tokenize('def body = """', equivalent);
  expect(following.tokens).toEqual([{ startIndex: 0, scopes: "string" }]);
  expect(groovyTokens.tokenize(" / 7 / 2 ", following.endState).tokens).toEqual(
    [
      { startIndex: 0, scopes: "" },
      { startIndex: 3, scopes: "number" },
      { startIndex: 4, scopes: "" },
      { startIndex: 7, scopes: "number" },
      { startIndex: 8, scopes: "" },
    ],
  );
});

it("ブロックから始める文と try の丸括弧では改行で前の式が終わる", () => {
  expect(
    colorMismatches(
      [["try", "keyword"], " (left"],
      [["/regex/", "string"], ") {"],
      ["left--"],
      [["/line/", "string"]],
      ["}"],
      [
        ["def", "keyword"],
        " amount = ",
        ["this", "keyword"],
        " / ",
        ["0x20", "number"],
      ],
      [
        ["def", "keyword"],
        " matcher = ",
        ["/x/", "string"],
        " / ",
        ["2", "number"],
      ],
      [["def", "keyword"], " decrement = left-- / ", ["2", "number"]],
    ),
  ).toEqual([]);
});

it("キーワードがメンバー名や変数名の場合は後続のスラッシュを除算にする", () => {
  for (const target of [
    "map.default",
    "map?.default",
    "map??.default",
    "list*.default",
    "map.@default",
    "var",
    "trait",
    "as",
    "in",
  ]) {
    const parts = target.split(/(default|var|trait|as|in)$/);
    expect(
      colorMismatches(
        [
          ["assert", "keyword"],
          " ",
          parts[0],
          [parts[1], "keyword"],
          " / ",
          ["2", "number"],
        ],
        [["def", "keyword"], " nextLine = ", ["42", "number"]],
      ),
    ).toEqual([]);
  }
  expect(
    colorMismatches(
      [["assert", "keyword"], " map."],
      [["default", "keyword"], " / ", ["2", "number"]],
      [["def", "keyword"], " nextLine = ", ["42", "number"]],
    ),
  ).toEqual([]);
});

it("式の右辺と return に使う slashy 文字列を除算にしない", () => {
  expect(
    colorMismatches(
      [
        ["assert", "keyword"],
        " ",
        ["'x'", "string"],
        " ",
        ["in", "keyword"],
        " ",
        ["/xyz/", "string"],
      ],
      [
        ["assert", "keyword"],
        " ",
        ["'x'", "string"],
        " ",
        ["!in", "keyword"],
        " ",
        ["/abc/", "string"],
      ],
      [["assert", "keyword"], " ", ["'y'", "string"]],
      [["in", "keyword"], " ", ["/xyz/", "string"]],
      [["return", "keyword"], " ", ["/pattern/", "string"]],
    ),
  ).toEqual([]);
});

it("長大行は色分けを省き、次の行は開いていた文字列を引き継がずに色分けする", () => {
  const initial = groovyTokens.getInitialState();
  const limit = "def limit = 42";
  expect(
    groovyTokens.tokenize(limit.padEnd(19_999), initial).tokens[0],
  ).toEqual({ startIndex: 0, scopes: "keyword" });
  expect(groovyTokens.tokenize(limit.padEnd(20_000), initial).tokens).toEqual(
    [],
  );

  const openString = groovyTokens.tokenize('def text = """', initial).endState;
  const skipped = groovyTokens.tokenize("x".repeat(20_000) + '"""', openString);
  expect(skipped.tokens).toEqual([]);
  expect(
    groovyTokens.tokenize("def next = 42", skipped.endState).tokens,
  ).toEqual([
    { startIndex: 0, scopes: "keyword" },
    { startIndex: 3, scopes: "" },
    { startIndex: 11, scopes: "number" },
  ]);
});

it("閉じ記号と重なるスラッシュのエスケープは、次の行の閉じ記号まで文字列として色分けする", () => {
  expect(
    colorMismatches(
      [["def", "keyword"], " slash = ", ["/foo\\/; print r", "string"]],
      [
        ["continued/", "string"],
        "; ",
        ["def", "keyword"],
        " after = ",
        ["42", "number"],
      ],
      [["def", "keyword"], " dollar = ", ["$/foo$/$; print r", "string"]],
      [
        ["continued/$", "string"],
        "; ",
        ["def", "keyword"],
        " done = ",
        ["42", "number"],
      ],
    ),
  ).toEqual([]);
});

it("ファイル先頭の連続するシェルヘッダーをコメントとして色分けする", () => {
  expect(
    colorMismatches(
      [[' \t#!/usr/bin/env groovy """', "comment"]],
      [['#! test """', "comment"]],
      [["def", "keyword"], " answer = ", ["42", "number"]],
      ["#! later"],
    ),
  ).toEqual([]);
  expect(
    colorMismatches(
      [["#!/usr/bin/env groovy", "comment"]],
      [" \t#! an indented continuation"],
      ["#! after the header"],
    ),
  ).toEqual([]);
  expect(
    colorMismatches(
      [],
      ["#! after a blank line"],
      [["def", "keyword"], " answer = ", ["42", "number"]],
    ),
  ).toEqual([]);
});
