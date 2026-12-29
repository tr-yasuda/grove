import { it, expect } from "vitest";
import { analyze } from "./graph.ts";

it("TSとRustの複数行宣言で開始行と解決に使った名前の行を返す", async () => {
  const sources = new Map([
    ["core.ts", "export const a = 1, b = 2, c = 3;"],
    ["bridge.ts", 'import {\r\n a,\u2028 b,\u2029 c,\n} from "./core.js";'],
    ["src/lib.rs", "mod\napi;"],
    ["src/api.rs", "use crate::\r\nleaf::\nValue;"],
    ["src/leaf.rs", "pub struct Value;"],
  ]);
  const report = await analyze(
    new Set(sources.keys()),
    sources,
    new Set(["core.ts", "src/leaf.rs"]),
  );
  expect(report.links).toMatchObject([
    { path: "bridge.ts", via: "core.ts", line: 1, referenceLine: 5 },
    { path: "src/api.rs", via: "src/leaf.rs", line: 1, referenceLine: 2 },
    { path: "src/lib.rs", via: "src/api.rs", line: 1, referenceLine: 2 },
  ]);
});

it("JSの相対パスが続く行継続は参照先のファイル名が始まる行を返す", async () => {
  const source = ['import "./\\', "\\", "\\", 'core.js";'].join("\r\n");
  const report = await analyze(
    new Set(["entry.js", "core.js"]),
    new Map([
      ["entry.js", source],
      ["core.js", "export {};"],
    ]),
    new Set(["core.js"]),
  );
  expect(report.links).toMatchObject([
    { path: "entry.js", via: "core.js", line: 1, referenceLine: 4 },
  ]);
});
function report(contents: Record<string, string>, seed: string) {
  const sources = new Map(Object.entries(contents));
  return analyze(new Set(sources.keys()), sources, new Set([seed]));
}
it("TSの相対参照・再エクスポート・循環をたどり、文字列やコメントを除く", async () => {
  const result = await report(
    {
      "src/core.ts": 'import "./index.js"',
      "src/index.ts": 'export {\n  core,\n} from "./core.js";',
      "src/test/core.test.ts": '// a\nimport { core } from ".."\n',
      "src/ui.tsx": 'const mod = import("./index")',
      "src/cli.cts": 'const ref = require("./core.ts")',
      "src/unused.ts":
        '/* import "./core" */\nconst example = "import(\'./core\')"',
      "src/missing.ts": 'import "./none"',
    },
    "src/core.ts",
  );
  expect(result.direct).toBe(2);
  expect(result.total).toBe(4);
  expect(result.tests).toBe(1);
  expect(result.unresolved).toBe(1);
  expect(result.results[0]).toEqual({
    path: "src/test/core.test.ts",
    line: 2,
    test: true,
    distance: 2,
    via: "src/index.ts",
  });
});
it("Rustのmod、crate、superを解決し、別クレートの同名モジュールを混同しない", async () => {
  const result = await report(
    {
      "one/src/lib.rs": "mod db; pub mod api;",
      "one/src/db/mod.rs": "pub mod query;",
      "one/src/db/query.rs": "pub fn get() {}",
      "one/src/db/tests.rs": "use super::query::get;",
      "one/src/api.rs": "use crate::db::query::get;",
      "one/src/doc.rs": 'let text=r#"use crate::db::query::get;"#;',
      "two/src/api.rs": "use crate::db::query::get;",
      "two/src/db/query.rs": "pub fn get() {}",
    },
    "one/src/db/query.rs",
  );
  expect(result.direct).toBe(3);
  expect(result.total).toBe(4);
  expect(result.tests).toBe(1);
  expect(result.results[0].path).toBe("one/src/db/tests.rs");
});
it("インポート名の from に続いて実際のモジュール名を解決する", async () => {
  const result = await report(
    {
      "src/core.ts": "export const from=1",
      "src/consumer.ts": 'import { from } from "./core.js";',
    },
    "src/core.ts",
  );
  expect(result.results.map((item) => item.path)).toEqual(["src/consumer.ts"]);
});

it("正規表現中の引用符・文字クラス・エスケープを読み飛ばし、後続の参照と除算中の参照を保つ", async () => {
  const result = await report(
    {
      "src/core.ts": "",
      "src/quote.ts": 'const quote = /"/;\nimport "./core.ts";',
      "src/class.js": "const quote = /[/']/g;\nrequire('./core');",
      "src/escape.js":
        "function pattern() { return /a\\/'/i; }\nimport './core';",
      "src/view.tsx": 'const view = <p></p>; import "./core";',
      "src/divide.ts": 'const ratio = count++ / require("./core").size / 2;',
      "src/unused.ts": 'const demo = /require(".")/;',
    },
    "src/core.ts",
  );
  expect(result.unresolved).toBe(0);
  expect(
    Object.fromEntries(result.results.map(({ path, line }) => [path, line])),
  ).toEqual({
    "src/quote.ts": 2,
    "src/class.js": 2,
    "src/escape.js": 2,
    "src/divide.ts": 1,
    "src/view.tsx": 1,
  });
});

it("Rust の入れ子コメント全体を除外して後続の行番号を保ち、JS のコメントは最初の終端で閉じる", async () => {
  const result = await report(
    {
      "src/core.rs": "",
      "src/unused.rs": "/* outer /* inner */ use crate::core; */",
      "src/open.rs": "/* outer /* inner */ use crate::core;",
      "src/api.rs":
        "/* outer\n/* inner /* deep */ */\nuse crate::missing; */\nuse crate::core;",
    },
    "src/core.rs",
  );
  expect(result.unresolved).toBe(0);
  expect(result.results).toEqual([
    expect.objectContaining({ path: "src/api.rs", line: 4 }),
  ]);
  const js = await report(
    { "main.js": '/* outer /* inner */ import "./core";', "core.js": "" },
    "core.js",
  );
  expect(js.direct).toBe(1);
});

it.each([",", ", {}"])(
  "動的 import の末尾に %s があっても固定の参照先と未解決数を記録する",
  async (suffix) => {
    const result = await report(
      {
        "src/core.ts": "",
        "src/load.ts": `// load\nimport("./core.js"${suffix});`,
        "src/load.test.ts": 'import "./load";',
        "src/missing.ts": `import("./absent.js"${suffix});`,
        "src/computed.ts": `import("./core.js" + name${suffix});`,
      },
      "src/core.ts",
    );
    expect(result.unresolved).toBe(1);
    expect(result.results).toEqual([
      expect.objectContaining({
        path: "src/load.test.ts",
        distance: 2,
        test: true,
      }),
      expect.objectContaining({ path: "src/load.ts", distance: 1, line: 2 }),
    ]);
  },
);

it("表示上限を超えても影響を受ける総数を返し、末尾で見つけたテストを優先する", async () => {
  const sources = new Map([["core.ts", "export const value = 1;"]]);
  for (let index = 0; index < 105; index++)
    sources.set(`consumer-${index}.ts`, 'import "./core";');
  sources.set("consumer.test.ts", 'import "./consumer-104";');
  const report = await analyze(
    new Set(sources.keys()),
    sources,
    new Set(["core.ts"]),
  );
  expect(report).toMatchObject({
    parsed: 107,
    total: 106,
    direct: 105,
    tests: 1,
  });
  expect(report.results).toHaveLength(100);
  expect(report.results[0]).toEqual({
    path: "consumer.test.ts",
    via: "consumer-104.ts",
    line: 1,
    distance: 2,
    test: true,
  });
  expect(report.results.some(({ path }) => path === "consumer-104.ts")).toBe(
    false,
  );
  const route = report.links.filter(
    ({ path }) =>
      path.startsWith("consumer-104") || path === "consumer.test.ts",
  );
  expect(route).toMatchObject([
    { path: "consumer.test.ts", via: "consumer-104.ts", line: 1 },
    { path: "consumer-104.ts", via: "core.ts", line: 1 },
  ]);
  expect(report.links).toHaveLength(101);
});
