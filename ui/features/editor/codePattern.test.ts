import { expect, it } from "vitest";
import { findCodePattern } from "./codePattern.ts";
import type { CodePatternQuery } from "./codePatternQuery.ts";

function search(
  text: string,
  pattern: string,
  options: Partial<CodePatternQuery> = {},
) {
  return findCodePattern({
    text,
    pattern,
    language: "typescript",
    path: "orders.ts",
    ...options,
  });
}

it("同名の可変部分を構文で照合し、別名と無名の可変部分には別の値を許す", () => {
  const first = "assert.equal(state.items[0], state . items[0])";
  const second = "assert.equal(state.items[0], state.items[1])";
  const third = "assert.equal(order, account)";
  const source = [first, second, third].join(";\n");
  expect(search(source, "assert.equal($value$, $value$)")).toEqual({
    matches: [{ offset: 0, preview: first }],
    limited: false,
  });
  const all = {
    matches: [
      { offset: 0, preview: first },
      { offset: first.length + 2, preview: second },
      { offset: first.length + second.length + 4, preview: third },
    ],
    limited: false,
  };
  expect(search(source, "assert.equal($actual$, $expected$)")).toEqual(all);
  expect(search(source, "assert.equal($_$, $_$)")).toEqual(all);
});

it("型注釈と JSX のタグを保ったまま識別子を照合する", () => {
  const first = "function show(item: number) { return item; }";
  const second = "function show(item: boolean) { return item; }";
  const third = "function show(item: number) { return other; }";
  const optional = "function show(item?: number) { return item; }";
  const source = [first, second, third, optional].join("\n");
  expect(
    search(source, "function show($name$: number) { return $name$; }"),
  ).toEqual({
    matches: [{ offset: 0, preview: first }],
    limited: false,
  });
  const element = "<Card>{record.id}</Card>";
  expect(
    search(`const view = ${element};`, "<$Tag$>{$_$}</$Tag$>", {
      path: "orders.tsx",
    }),
  ).toEqual({
    matches: [{ offset: 13, preview: element }],
    limited: false,
  });
});

it("式・文・宣言の形を区別し、コード例と本文の構文エラーを示す", () => {
  expect(
    search("function close() { return order.id; }", "return $id$;"),
  ).toEqual({
    matches: [{ offset: 19, preview: "return order.id;" }],
    limited: false,
  });
  expect(search('report("日本語");', '"日本語"')).toEqual({
    matches: [{ offset: 7, preview: '"日本語"' }],
    limited: false,
  });
  expect(search("const record = { a: 1, b: 2 };", "{ a: 1, b: 2 }")).toEqual({
    matches: [{ offset: 15, preview: "{ a: 1, b: 2 }" }],
    limited: false,
  });
  expect(search("let pending; let ready = 1;", "let $name$;")).toEqual({
    matches: [{ offset: 0, preview: "let pending;" }],
    limited: false,
  });
  expect(search("let value = 1;", "const $name$ = 1;")).toEqual({
    matches: [],
    limited: false,
  });
  expect(search("let value = 1;", "let value = 1; value;")).toEqual({
    error: "pattern",
  });
  expect(search("let value = 1;", "// nothing")).toEqual({ error: "pattern" });
  expect(search("let value = 1;", "report(")).toEqual({ error: "pattern" });
  expect(search("report(order.id); report(", "report($id$)")).toEqual({
    error: "source",
  });
});

it("短縮プロパティを一度だけ表示し、同じ位置から始まる別の構文は区別する", () => {
  expect(search("const object = { value };", "value")).toEqual({
    matches: [{ offset: 17, preview: "value" }],
    limited: false,
  });
  const result = search("call(1)", "$node$");
  expect(result).toEqual({
    matches: [
      { offset: 0, preview: "call(1)" },
      { offset: 0, preview: "call" },
      { offset: 5, preview: "1" },
    ],
    limited: false,
  });
});

it("上限を超える入力を拒否し、一覧には先頭100件と短い抜粋を返す", () => {
  const first = 'report("' + "x".repeat(512) + '")';
  const source = first + ";\n" + "report(1);\n".repeat(100);
  const result = search(source, "report($_$)");
  expect(result).toEqual({
    matches: [
      { offset: 0, preview: 'report("' + "x".repeat(152) + "…" },
      ...Array.from({ length: 99 }, (_, index) => ({
        offset: first.length + 2 + index * 11,
        preview: "report(1)",
      })),
    ],
    limited: true,
  });
  expect(search("report(1);\n".repeat(100), "report($_$)")).toMatchObject({
    limited: false,
  });
  expect(search(" ".repeat(512 * 1024 + 1), "call(1)")).toEqual({
    error: "source-limit",
  });
  expect(search("call(1)", " ".repeat(4096) + "1")).toEqual({
    error: "pattern-limit",
  });
});

it("裸の波括弧がオブジェクト式とブロックの両方に解釈できるときは両方を探す", () => {
  const block = "{ a: 1 }";
  const text = `const example = ${block};\n${block}\n`;
  expect(search(text, "{ $key$: $value$ }")).toEqual({
    matches: [
      { offset: 16, preview: block },
      { offset: 26, preview: block },
    ],
    limited: false,
  });
});

it("デコレーターがある TypeScript と CommonJS の先頭の return を解析する", () => {
  const angular =
    '@Component({ selector: "app-demo" })\nclass Example { run() { verify(注文.id); } }';
  expect(search(angular, "verify($値$)")).toEqual({
    matches: [
      { offset: angular.indexOf("verify"), preview: "verify(注文.id)" },
    ],
    limited: false,
  });
  const modern = "export @decorator class Example { run() { verify(1); } }";
  expect(
    search(modern, "@decorator class $Name$ { run() { verify($_$); } }"),
  ).toEqual({
    matches: [{ offset: 7, preview: modern.slice(7) }],
    limited: false,
  });
  const commonjs = "return require('./config');";
  expect(
    search(commonjs, "return require($path$);", {
      language: "javascript",
      path: "setup.cjs",
    }),
  ).toEqual({
    matches: [{ offset: 0, preview: commonjs }],
    limited: false,
  });
});

it("文字列の式と同じ値のディレクティブをそれぞれ表示する", () => {
  expect(
    search('"use client";\nconsole.log("use client");', '"use client";'),
  ).toEqual({
    matches: [
      { offset: 0, preview: '"use client";' },
      { offset: 26, preview: '"use client"' },
    ],
    limited: false,
  });
});

it("型宣言ファイルと ES モジュールを拡張子に沿って解析する", () => {
  const declaration = "const version: number;";
  for (const path of ["config.D.TS", "config.d.mts", "config.d.cts"]) {
    expect(
      search(declaration, "const $name$: number;", { path }),
      path,
    ).toEqual({
      matches: [{ offset: 0, preview: declaration }],
      limited: false,
    });
  }
  expect(
    search(declaration, "version", { path: "config.d.ts.backup.ts" }),
  ).toEqual({
    error: "source",
  });

  const script = "const legacy = 010;";
  expect(
    search(script, "legacy", { language: "javascript", path: "main.mjs" }),
  ).toEqual({
    error: "source",
  });
  for (const path of ["main.js", "main.mjs.compat.js"]) {
    expect(
      search(script, "legacy", { language: "javascript", path }),
      path,
    ).toEqual({
      matches: [{ offset: 6, preview: "legacy" }],
      limited: false,
    });
  }
});

it("演算子、引数の順番と個数、文字列の中身を区別する", () => {
  const line = 'compare(item.name, other.name, "$raw$")';
  const text = [
    line,
    "compare(item.name, other.name)",
    'compare(other.name, item.name, "$raw$")',
    'compare(item.name, other.name, "draft")',
  ].join(";\n");
  expect(search(text, 'compare(item.name, other.name, "$raw$")')).toEqual({
    matches: [{ offset: 0, preview: line }],
    limited: false,
  });
  expect(
    search(
      "total += draft; total -= draft; total = draft;",
      "$left$ += $right$",
    ),
  ).toEqual({
    matches: [{ offset: 0, preview: "total += draft" }],
    limited: false,
  });
  expect(search("@unfinished", "draft")).toEqual({ error: "source" });
  expect(search("const valid = 1;", "#!/usr/bin/env node\nvalid")).toEqual({
    error: "pattern",
  });
});

it("外側にループ、ジェネレーター、クラスや関数が必要なコード片を探す", () => {
  const loop = "while (running) { if (done) break; continue; }";
  expect(search(loop, "break;")).toEqual({
    matches: [{ offset: loop.indexOf("break"), preview: "break;" }],
    limited: false,
  });
  expect(search(loop, "continue;")).toEqual({
    matches: [{ offset: loop.indexOf("continue"), preview: "continue;" }],
    limited: false,
  });

  const generator = "function* changes() { yield order.id; }";
  expect(search(generator, "yield $value$;")).toEqual({
    matches: [
      { offset: generator.indexOf("yield"), preview: "yield order.id" },
    ],
    limited: false,
  });

  const account =
    "class Account { #value = 1; get balance() { return this.#value; } }";
  expect(search(account, "this.#value")).toEqual({
    matches: [
      { offset: account.indexOf("this.#value"), preview: "this.#value" },
    ],
    limited: false,
  });

  const factory = "function inspect() { return new.target; }";
  expect(search(factory, "new.target")).toEqual({
    matches: [{ offset: factory.indexOf("new.target"), preview: "new.target" }],
    limited: false,
  });
  expect(search("fetch(draft);", "let [same, same] = list;")).toEqual({
    error: "pattern",
  });
  expect(search("break;", "break;")).toEqual({ error: "source" });
});

it("CommonJS 向け TypeScript の export を含むファイルも検索する", () => {
  const text =
    "import file = require('node:fs');\nexport function read() { return file.readFileSync(path); }";
  const preview = "file.readFileSync(path)";
  expect(
    search(text, "file.readFileSync($path$)", { path: "main.cts" }),
  ).toEqual({
    matches: [{ offset: text.indexOf(preview), preview }],
    limited: false,
  });
});

it("型名の位置に置いた可変部分は型全体を照合し、同じ型に束縛する", () => {
  const expressions = [
    "(x: number): number => x",
    "(x: Item[]): Item[] => x",
    "(x: number): Item[] => x",
  ];
  const source = expressions
    .map((value, index) => `const f${index} = ${value};`)
    .join("\n");
  expect(search(source, "(x: $型$): $型$ => x")).toEqual({
    matches: expressions
      .slice(0, 2)
      .map((preview) => ({ offset: source.indexOf(preview), preview })),
    limited: false,
  });
  const generic = "(x: Result<Item[]>, y: Result<number>) => x";
  const otherGeneric = "(x: Result<Item[]>, y: Option<number>) => x";
  const declarations = `const first = ${generic};\nconst second = ${otherGeneric};`;
  expect(
    search(declarations, "(x: $型名$<Item[]>, y: $型名$<number>) => x"),
  ).toEqual({
    matches: [{ offset: declarations.indexOf(generic), preview: generic }],
    limited: false,
  });
});

it("リテラルの表記とコメントを無視し、可変名を含む通常の識別子は名前で探す", () => {
  const named = "show(prefix$value$, $value$suffix);";
  const call = "show(/* 前 */ item, 'ready');";
  const source = [
    named,
    "show(other, $value$suffix);",
    "show(prefix$value$, actual);",
    call,
  ].join("\n");
  expect(search(source, "show(prefix$value$, $value$suffix)")).toEqual({
    matches: [{ offset: 0, preview: named.slice(0, -1) }],
    limited: false,
  });
  expect(search(source, 'show(item, "ready")')).toEqual({
    matches: [{ offset: source.indexOf(call), preview: call.slice(0, -1) }],
    limited: false,
  });
});

it("入力の上限ちょうどまで検索し、抜粋の末尾で文字を分割しない", () => {
  const short = 'mark("' + "x".repeat(152) + '")';
  const long = 'mark("' + "x".repeat(153) + "🟢" + '")';
  const text = short + "; " + long;
  expect(search(text.padEnd(512 * 1024), "mark($_$)".padEnd(4096))).toEqual({
    matches: [
      { offset: 0, preview: short },
      { offset: short.length + 2, preview: 'mark("' + "x".repeat(153) + "…" },
    ],
    limited: false,
  });
});

it("JSX と TypeScript の入力を開いたファイルの言語で区別する", () => {
  const view = "const icon = <Badge />;";
  const jsx = "<Badge />";
  expect(
    search(view, jsx, { language: "javascript", path: "icons.js" }),
  ).toEqual({
    matches: [{ offset: 13, preview: jsx }],
    limited: false,
  });
  expect(search(view, "icon", { path: "icons.ts" })).toEqual({
    error: "source",
  });
  expect(
    search("const icon: string = 'badge';", "icon", {
      language: "javascript",
      path: "icons.js",
    }),
  ).toEqual({
    error: "source",
  });
});

it("TypeScript のパラメーターデコレーターと super の呼び出しを検索する", () => {
  const dependency =
    "class View extends Base { constructor(@inject(Supply) value: Supply) { super(value); } }";
  expect(search(dependency, "super($引数$)")).toEqual({
    matches: [{ offset: dependency.indexOf("super"), preview: "super(value)" }],
    limited: false,
  });
});

it("コード例に書かれていない外側の宣言を補わず export 一覧を探す", () => {
  const source = "const order = {}; export { order };";
  expect(search(source, "export { order };")).toEqual({
    matches: [
      { offset: source.indexOf("export"), preview: "export { order };" },
    ],
    limited: false,
  });
});

it("型付きの引数の宣言で識別子と配列の分割代入を区別する", () => {
  const named = "function read(row: [number]) { return 1; }";
  const destructured = "function read([row]: [number]) { return 1; }";
  expect(
    search(
      `${named}\n${destructured}`,
      "function read($row$: [number]) { return 1; }",
    ),
  ).toEqual({
    matches: [{ offset: 0, preview: named }],
    limited: false,
  });
});

it("同名の可変部分に入る関数の型注釈を区別する", () => {
  const different = "verify((item: Item) => item, (item) => item)";
  const same = "verify((item) => item, (item) => item)";
  const source = `${different};\n${same};`;
  expect(search(source, "verify($callback$, $callback$)")).toEqual({
    matches: [{ offset: source.indexOf(same), preview: same }],
    limited: false,
  });
});

it("型パラメーター宣言に書かれた名前を照合する", () => {
  const withOutput = "type Request<$Output$> = string;";
  const withResult = "type Response<Result> = string;";
  expect(
    search(`${withOutput}\n${withResult}`, "type $Name$<$Output$> = string;"),
  ).toEqual({
    matches: [{ offset: 0, preview: withOutput }],
    limited: false,
  });
});

it("非同期関数内のオブジェクト式を await を含むコード例で探す", () => {
  const object = "{ draft: await request(), ready: true }";
  const source = `async function build() { return ${object}; }`;
  expect(
    search(source, object, { language: "javascript", path: "drafts.js" }),
  ).toEqual({
    matches: [{ offset: source.indexOf(object), preview: object }],
    limited: false,
  });
});

it("TSX の属性で同じ JSX と異なる JSX を Unicode の可変名で区別する", () => {
  const same = "<Panel left={<Icons.Check />} right={<Icons.Check />} />";
  const different = "<Panel left={<Icons.Check />} right={<Icons.Close />} />";
  const source = `const other = ${different};\nconst matching = ${same};`;
  expect(
    search(source, "<Panel left={$𐐀$} right={$𐐀$} />", { path: "view.tsx" }),
  ).toEqual({
    matches: [{ offset: source.indexOf(same), preview: same }],
    limited: false,
  });
});

it("文字列の抜粋を短くしても途中にある UTF-16コード単位を保つ", () => {
  const start = 'mark("prefix\uD800';
  const source = start + "x".repeat(160) + '");';
  expect(search(source, "mark($_$)")).toEqual({
    matches: [{ offset: 0, preview: start + "x".repeat(147) + "…" }],
    limited: false,
  });
});
