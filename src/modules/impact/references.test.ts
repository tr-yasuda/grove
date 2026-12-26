import { expect, it } from "vitest";
import { references } from "./references.ts";

it("JSX 本文と属性の引用符を無視し、属性・子要素の式や後続の参照を拾う", () => {
  const text = [
    "const page = <>",
    '  <div title="require(\'./missing\')" fn={() => import("./attr")}>',
    "    Don't stop. import('./missing')",
    '    {ready && <Panel load={require("./panel")} />}',
    '    {import("./body")}',
    "  </div>",
    "</>;",
    "import './core';",
  ].join("\n");
  const files = new Set(["core.ts", "attr.ts", "body.ts", "panel.ts"]);
  const result = references("view.tsx", text, files);
  expect(result.unresolved).toBe(0);
  expect([...result.edges]).toEqual([
    ["attr.ts", 2],
    ["panel.ts", 4],
    ["body.ts", 5],
    ["core.ts", 8],
  ]);
});

it("テンプレートの補間式だけを解析し、入れ子と複数行でも参照位置を保つ", () => {
  const text = [
    'const label = `import("./ignored") \\${require("./ignored")}',
    '  ${({ fn: () => import("./core") }).fn()}',
    '  ${ready ? `nested ${require("./nested")}` : ""}`;',
    "const name = import(`./${part}.ts`);",
    "import(`./fixed`);",
    'import("./after");',
  ].join("\n");
  const result = references(
    "load.js",
    text,
    new Set(["core.ts", "nested.ts", "fixed.ts", "after.ts"]),
  );
  expect(result.unresolved).toBe(0);
  expect([...result.edges]).toEqual([
    ["core.ts", 2],
    ["nested.ts", 3],
    ["fixed.ts", 5],
    ["after.ts", 6],
  ]);
});

it.each(["app/src/api.rs", "app/src/api/mod.rs"])(
  "Rust の super で親 %s と crate 直下の型を解決し、子ファイルを優先する",
  (parent) => {
    const files = new Set([
      parent,
      "app/src/lib.rs",
      "app/src/api/item.rs",
      "src/lib.rs",
    ]);
    const result = references(
      "app/src/api/child.rs",
      "use super::Type;\nuse crate::Root;\nuse super::item::Item;",
      files,
    );
    expect(result.unresolved).toBe(0);
    expect([...result.edges]).toEqual([
      [parent, 1],
      ["app/src/lib.rs", 2],
      ["app/src/api/item.rs", 3],
    ]);
  },
);

it("TSX のジェネリック関数を JSX と混同しない", () => {
  const result = references(
    "view.tsx",
    'const load = <T,>(value: T) => import("./core");\nconst next = <T extends object>(value: T) => require("./next");',
    new Set(["core.ts", "next.ts"]),
  );
  expect([...result.edges]).toEqual([
    ["core.ts", 1],
    ["next.ts", 2],
  ]);
});

it("Rust の子モジュールから親のクレートルートを参照する", () => {
  const result = references(
    "src/api.rs",
    "use super::Type;",
    new Set(["src/lib.rs"]),
  );
  expect([...result.edges]).toEqual([["src/lib.rs", 1]]);
});

it.each([
  `const QUOTE: char = '"';`,
  `const BYTE: u8 = b'"';`,
  String.raw`const ESCAPED: char = '\"';`,
  String.raw`const APOSTROPHE: char = '\''; const HEX: char = '\x22';`,
  String.raw`const HEART: char = '\u{1F49A}'; const TREE: char = '🌳';`,
])("Rust の文字リテラル %s の後も参照と未解決数を保持する", (literal) => {
  const result = references(
    "src/api.rs",
    [
      literal,
      "use crate::core::Value;",
      "use crate::missing::Other;",
      'const END: &str = "end";',
    ].join("\n"),
    new Set(["src/core.rs"]),
  );
  expect([...result.edges]).toEqual([["src/core.rs", 2]]);
  expect(result.unresolved).toBe(1);
});

it("Rust のライフタイム間の use を保持し、バイト列や C 文字列内の例を除く", () => {
  const text = [
    "type Alias = &'static str;",
    "use crate::core::Value;",
    "type Name = &'static str;",
    'const B: &[u8] = br#"example " use crate::hidden; "#;',
    'const C: &std::ffi::CStr = cr#"example " use crate::hidden; "#;',
    "use crate::tail::Last;",
  ].join("\n");
  const result = references(
    "src/api.rs",
    text,
    new Set(["src/core.rs", "src/tail.rs"]),
  );
  expect([...result.edges]).toEqual([
    ["src/core.rs", 2],
    ["src/tail.rs", 6],
  ]);
  expect(result.unresolved).toBe(0);
});

it.each([
  "if (enabled)",
  "if (enabled) {}",
  "if /* 条件 */ (ready((value)) && other())",
  "while (test(value))",
  "for (let i=0; i<2; i++)",
  "for await (const item of items())",
  "with (scope)",
])(
  "制御文 %s の後の正規表現を読み飛ばし、次の相対参照と未解決数を保つ",
  (header) => {
    const result = references(
      "entry.js",
      [
        header + ' /"/.test(value);',
        'import "./core";',
        'import "./missing";',
      ].join("\n"),
      new Set(["core.ts"]),
    );
    expect([...result.edges]).toEqual([["core.ts", 2]]);
    expect(result.unresolved).toBe(1);
  },
);

it.each([
  "(value)",
  "compute(value)",
  "obj.if(value)",
  "obj?.while(value)",
  "obj.#for(value)",
  "obj.else",
  "obj.do",
  "obj.return",
  "obj?.in",
  "obj.#delete",
  "const fn = function named() {}",
  "const ratio = {}",
  "const ratio = { nested: {} }",
  "const ratio = function () {}",
])("式 %s の後の割り算では右辺の参照を読み飛ばさない", (expression) => {
  const result = references(
    "entry.ts",
    expression + ' / require("./core");',
    new Set(["core.ts"]),
  );
  expect([...result.edges]).toEqual([["core.ts", 1]]);
  expect(result.unresolved).toBe(0);
});

it.each([
  "if (enabled) {}",
  "if (enabled) { if (ready) { call({}); } }",
  "if (enabled) {} else",
  "if (enabled) {} else {}",
  "do",
  "try {} catch (error) {} finally {}",
  "{}",
])(
  "文 %s の直後の正規表現から偽の参照を拾わず、その後の参照を保つ",
  (prefix) => {
    const result = references(
      "entry.js",
      [
        prefix +
          ' /import(".")"/.test(value);' +
          (prefix === "do" ? " while (ready);" : ""),
        'import "./core";',
        'import "./missing";',
      ].join("\n"),
      new Set(["core.ts"]),
    );
    expect([...result.edges]).toEqual([["core.ts", 2]]);
    expect(result.unresolved).toBe(1);
  },
);

it.each(["'", '"'])(
  "閉じていない引用符 %s が次の行の参照を隠さない",
  (quote) => {
    const result = references(
      "entry.ts",
      "const broken = " +
        quote +
        "text\nimport " +
        quote +
        "./core" +
        quote +
        ";",
      new Set(["core.ts"]),
    );
    expect([...result.edges]).toEqual([["core.ts", 2]]);
  },
);

const lineBreaks = ["\n", "\r\n", "\r", "\u2028", "\u2029"];
it.each(lineBreaks)("行継続 %j を含む文字列内の参照を除く", (newline) => {
  const result = references(
    "entry.js",
    'const label = "sample\\' +
      newline +
      "import('./ignored')" +
      '";\nimport "./core";',
    new Set(["core.ts"]),
  );
  expect([...result.edges]).toEqual([["core.ts", 3]]);
  expect(result.unresolved).toBe(0);
});

it.each(lineBreaks)(
  "行終端 %j でコメントを終え、複数行の構文に続く参照位置を保つ",
  (newline) => {
    const result = references(
      "view.tsx",
      [
        '// import "./ignored";',
        'import "./core";',
        "/*",
        '*/ const view = <div title="a',
        'b">text',
        "more</div>;",
        "const label = `a ${1}\\",
        "b`;",
        'import "./after";',
        'import "./missing";',
      ].join(newline),
      new Set(["core.ts", "after.ts"]),
    );
    expect([...result.edges]).toEqual([
      ["core.ts", 2],
      ["after.ts", 9],
    ]);
    expect(result.unresolved).toBe(1);
  },
);

it.each(["\u2028", "\u2029"])(
  "文字列内の %j は引用符を閉じず行番号だけを進める",
  (newline) => {
    const result = references(
      "entry.ts",
      [
        'const a = "',
        "import('./ignored')\";",
        "const b = '",
        'import("./ignored")\';',
        'import "./core";',
      ].join(newline),
      new Set(["core.ts"]),
    );
    expect([...result.edges]).toEqual([["core.ts", 5]]);
    expect(result.unresolved).toBe(0);
  },
);

it.each(["'", '"'])(
  "閉じない %s 内の大量のエスケープを読み飛ばして次の行から再開する",
  (quote) => {
    const result = references(
      "entry.js",
      quote +
        ("\\" + quote).repeat(32000) +
        "import('./ignored')\rimport './core';",
      new Set(["core.ts"]),
    );
    expect([...result.edges]).toEqual([["core.ts", 2]]);
    expect(result.unresolved).toBe(0);
  },
);

it("Rust の複数行文字列や行コメント内の参照を無視し LF で行番号を進める", () => {
  const result = references(
    "src/lib.rs",
    'const S: &str = "a\nmod ignored;";\n// a\u2028mod ignored;\nmod core;',
    new Set(["src/core.rs"]),
  );
  expect([...result.edges]).toEqual([["src/core.rs", 4]]);
  expect(result.unresolved).toBe(0);
});

it.each(["const x = value <", "function f() {}", "export function f() {}"])(
  "%s の直後の正規表現が同じ行の参照を隠さない",
  (prefix) => {
    const result = references(
      "entry.js",
      prefix + ' /"/.test(value); import "./core";',
      new Set(["core.ts"]),
    );
    expect([...result.edges]).toEqual([["core.ts", 1]]);
  },
);

it.each(lineBreaks)(
  "相対パスの行継続 %j を取り除き、後続の行番号を保つ",
  (newline) => {
    const result = references(
      "entry.js",
      'import "./co\\' + newline + 're";\nrequire("./next",);',
      new Set(["core.ts", "next.ts"]),
    );
    expect([...result.edges]).toEqual([
      ["core.ts", 1],
      ["next.ts", 3],
    ]);
    expect(result.unresolved).toBe(0);
  },
);

it("同名のメソッドや非公開メンバーと実際のモジュール参照を区別する", () => {
  const text = [
    "loader.import('./method');",
    "obj?.require('./optional');",
    "this.#import('./private');",
    "loader /* comment */ . import('./ignored');",
    "import('./actual');",
    "require('./real');",
  ].join("\n");
  const files = new Set(["method.ts", "actual.ts", "real.ts"]);
  const result = references("view.ts", text, files);
  expect(result.unresolved).toBe(0);
  expect([...result.edges]).toEqual([
    ["actual.ts", 5],
    ["real.ts", 6],
  ]);
});

it("スプレッド構文の直後の参照をメソッドと取り違えない", () => {
  const text = [
    "const options = { ...require('./defaults') };",
    "Object.assign({}, ...require('./parts'));",
  ].join("\n");
  const files = new Set(["defaults.ts", "parts.ts"]);
  expect([...references("view.ts", text, files).edges]).toEqual([
    ["defaults.ts", 1],
    ["parts.ts", 2],
  ]);
});
