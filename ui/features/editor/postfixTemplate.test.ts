import { expect, it } from "vitest";
import { postfixEdit } from "./postfixTemplate.ts";

it("否定した条件に元の呼び出しを一度だけ含める", () => {
  const source = "read().ifnot;";
  const edit = postfixEdit("file.js", source, source.length - 1, "  ", "\n");
  expect(edit).toEqual({
    start: 0,
    end: source.length,
    text: "if (!(read())) {\n  \n}",
    caret: "if (!(read())) {\n  ".length,
  });
});

it.each([
  ["JS のトップレベル", "file.js", "ready().if", "if (ready()) {\n  \n}"],
  [
    "TS の型引数つきの呼び出し",
    "file.ts",
    "ready<Model>().if;",
    "if (ready<Model>()) {\n  \n}",
  ],
  ["JSX 式", "file.jsx", "(<Panel />).if", "if ((<Panel />)) {\n  \n}"],
  [
    "TSX の型引数つき JSX 式",
    "file.tsx",
    "(<Panel<Model> />).if",
    "if ((<Panel<Model> />)) {\n  \n}",
  ],
  [
    "switch の節",
    "file.ts",
    "switch (x) {\n  case 1:\n    ready().if; // 残す\n}",
    "switch (x) {\n  case 1:\n    if (ready()) {\n      \n    } // 残す\n}",
  ],
  [
    "名前空間の文リスト",
    "file.ts",
    "namespace Area { ready().if; }",
    "namespace Area { if (ready()) {\n  \n} }",
  ],
  [
    "タブ、CRLF、UTF-16 の位置",
    "file.tsx",
    "function show() {\r\n\tshow('📦').if;\r\n}\r\n",
    "function show() {\r\n\tif (show('📦')) {\r\n\t\t\r\n\t}\r\n}\r\n",
  ],
  [
    "複数行の引数",
    "file.ts",
    "function open() {\n  ready(\n    config,\n  ).if\n}",
    "function open() {\n  if (ready(\n    config,\n  )) {\n    \n  }\n}",
  ],
  [
    "オプショナルチェーン",
    "file.ts",
    "store?.read().if",
    "if (store?.read()) {\n  \n}",
  ],
])("%s の式を条件に取り込む", (_scenario, path, source, expected) => {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const indent = source.includes("\t") ? "\t" : "  ";
  const edit = postfixEdit(
    path,
    source,
    source.indexOf(".if") + 3,
    indent,
    eol,
  );
  expect(edit).toBeDefined();
  if (!edit) return;
  const actual =
    source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  expect(actual).toBe(expected);
  expect(actual.slice(edit.caret, edit.caret + eol.length)).toBe(eol);
});

it.each([
  ["文字列", '"value.if"'],
  ["テンプレート文字列", "`value.if`"],
  ["正規表現", "/value.if/"],
  ["行コメント", "// value.if"],
  ["ブロックコメント", "/* value.if */"],
  ["JSX の本文", "<Panel>value.if</Panel>"],
  ["JSX の属性", "<Panel enabled={value.if} />"],
  ["呼び出しの引数", "report(value.if);"],
  ["変数の初期化子", "const result = value.if;"],
  ["return の引数", "function get() { return value.if; }"],
  ["条件式の一部", "ready && value.if;"],
  ["if の括弧のない本体", "if (ready) value.if; else retry();"],
  ["for の括弧のない本体", "for (const x of xs) value.if;"],
  ["ラベルの直下", "label: value.if;"],
  ["直後のメンバー", "value.if.member;"],
  ["名前の残りがある", "value.iffy;"],
  ["オプショナルメンバーを直接使う", "value?.if;"],
  ["直前の文と改行をまたぐ呼び出し", "before()\n(value).if;"],
  ["直前の文と改行をまたぐ添字", "before()\n[value].if;"],
  ["直前の文と改行をまたぐタグ", "before()\n`value`.if;"],
  ["直前の文と Unicode の改行をまたぐ呼び出し", "before()\u2028(value).if;"],
  ["直後の文と改行をまたぐ添字", "value.if\n[0]"],
  ["展開する範囲の末尾にコメントがある", "value.if /* keep */;"],
  ["片方の括弧が未入力", "function run() {\n  call().if\n"],
  ["super 自体は式として使えない", "super.if;"],
  ["単独のプライベート名", "class Check { #ready; run() { #ready.if; } }"],
  [
    "括弧に入れた単独のプライベート名",
    "class Check { #ready; run() { ((#ready)).if; } }",
  ],
])("%s の入力は保持する", (_scenario, source) => {
  const offset = source.lastIndexOf(".if") + 3;
  expect(postfixEdit("file.tsx", source, offset, "  ", "\n")).toBeUndefined();
});

it.each([
  ["CR", "\r"],
  ["U+2028", "\u2028"],
  ["U+2029", "\u2029"],
])("%s の後の行からインデントを引き継ぐ", (_name, lineBreak) => {
  const source = `function run() {${lineBreak}  ready().if;${lineBreak}}`;
  const offset = source.indexOf(".if") + 3;
  const edit = postfixEdit("file.ts", source, offset, "  ", "\n");
  expect(edit?.text).toBe("if (ready()) {\n    \n  }");
});

it.each([
  [
    "外側の式もプロパティ参照になっているコールバック内の式",
    "subscribe(() => {\n  ready().if;\n}).active;",
    "subscribe(() => {\n  if (ready()) {\n    \n  }\n}).active;",
  ],
  ["先頭行の字下げ", "  ready().if;", "  if (ready()) {\n    \n  }"],
  [
    "独立した式を始められないドットの前の改行",
    "service\n  .check().if;",
    "if (service\n  .check()) {\n  \n}",
  ],
  [
    "前の文の後で始まる呼び出し",
    "before()\nready().if",
    "before()\nif (ready()) {\n  \n}",
  ],
  [
    "セミコロンの前の空白とタブ",
    "ready().if \t; // 保持",
    "if (ready()) {\n  \n} // 保持",
  ],
  [
    "複数行のコンストラクター引数",
    "new Service(\n  settings\n).if",
    "if (new Service(\n  settings\n)) {\n  \n}",
  ],
])("%s を展開する", (_scenario, source, expected) => {
  const edit = postfixEdit(
    "file.ts",
    source,
    source.indexOf(".if") + 3,
    "  ",
    "\n",
  );
  expect(
    edit && source.slice(0, edit.start) + edit.text + source.slice(edit.end),
  ).toBe(expected);
});

it.each([
  ["コンストラクターと引数の間にある改行", "new Service\n(value).if;"],
  ["前行で作った値と呼び出しの間にある改行", "new Service()\n(value).if;"],
])("%s がある場合は展開しない", (_scenario, source) => {
  expect(
    postfixEdit("file.ts", source, source.indexOf(".if") + 3, "  ", "\n"),
  ).toBeUndefined();
});

it("直前の文の深いプロパティ参照をたどらずにカーソルの式を展開する", () => {
  const previous = "root" + ".x".repeat(32000) + ";\n";
  const text = previous + "ready().if;";
  const edit = postfixEdit("file.ts", text, text.length - 1, "  ", "\n");
  expect(edit?.start).toBe(previous.length);
  expect(edit?.text).toBe("if (ready()) {\n  \n}");
});

it("変数の初期化子は次の文に深いプロパティ参照があっても展開しない", () => {
  const current = "const result = ready().if";
  const text = current + "\nroot" + ".x".repeat(32000) + ";";
  expect(
    postfixEdit("file.ts", text, current.length, "  ", "\n"),
  ).toBeUndefined();
});
