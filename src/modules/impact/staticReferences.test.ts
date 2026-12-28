import { expect, it } from "vitest";
import { scanStaticReferences } from "./staticReferences.ts";
import { compareSourceCycles } from "./sourceCycles.ts";

it("静的な相対宣言だけを解決し、型専用参照の行を保持する", async () => {
  const sources = new Map([
    [
      "view.tsx",
      String.raw`import type { Entity } from "./\u0065ntity.js";
export type { Fields } from "./model/index.js";
export * from "./data.json";
const dynamic = import("./dynamic.js");
const legacy = require("./legacy.js");
const example = 'import "./example.js"';
import "@local/aliased";
const view = <main />;`,
    ],
    ["entity.ts", "export interface Entity {}"],
    ["model/index.ts", "export interface Fields {}"],
    ["dynamic.ts", ""],
    ["legacy.ts", ""],
    ["example.ts", ""],
  ]);
  const scriptFiles = new Set(sources.keys());
  const files = new Set([...scriptFiles, "data.json"]);
  const result = await scanStaticReferences(files, scriptFiles, sources);
  expect([...result.edges.get("view.tsx")!]).toEqual([
    ["entity.ts", 1],
    ["model/index.ts", 2],
  ]);
  expect(result.coverage).toEqual({
    skipped: 0,
    parseErrors: 0,
    unresolved: 0,
  });
});

it("ディレクトリへの参照でルート外のパスを作らず、index だけを探索する", async () => {
  const sources = new Map([
    ["a.ts", 'import "..";\nimport "./dir/";\n'],
    ["...ts", 'import "./a";\n'],
    ["dir/.ts", ""],
    ["dir/index.ts", ""],
  ]);
  const paths = new Set(sources.keys());
  const report = await scanStaticReferences(paths, paths, sources);
  expect([...report.edges.get("a.ts")!]).toEqual([["dir/index.ts", 2]]);
  expect(report.coverage.unresolved).toBe(1);
});

it("唯一の宣言ファイルを相対パスの型専用参照として解決する", async () => {
  const sources = new Map([
    [
      "api.ts",
      `import type { Api } from "./api-types.js";
import type { Task } from "./task.mjs";
import type { Result } from "./result.cjs";
export type { Config } from "./config";`,
    ],
    ["api-types.d.ts", "export type Api = string;"],
    ["task.d.mts", "export type Task = string;"],
    ["result.d.cts", "export type Result = string;"],
    ["config.d.ts", "export type Config = string;"],
  ]);
  const paths = new Set(sources.keys());
  const report = await scanStaticReferences(paths, paths, sources);
  expect([...report.edges.get("api.ts")!]).toEqual([
    ["api-types.d.ts", 1],
    ["task.d.mts", 2],
    ["result.d.cts", 3],
    ["config.d.ts", 4],
  ]);
  expect(report.coverage.unresolved).toBe(0);
});

it("同じ参照元に別の未解決参照があっても、行き先を照合できた循環を表示する", async () => {
  const previous = new Map([
    ["a.ts", 'import "./missing";\n'],
    ["b.ts", 'import "./a";\n'],
  ]);
  const current = new Map(previous).set(
    "a.ts",
    'import "./missing";\nimport "./b";\n',
  );
  const paths = new Set(previous.keys());
  const results = compareSourceCycles(
    await scanStaticReferences(paths, paths, previous),
    await scanStaticReferences(paths, paths, current),
  );
  expect(results.previous.unresolved).toBe(1);
  expect(results.current.unresolved).toBe(1);
  expect(results.introduced.total).toBe(1);
  expect(results.introduced.paths[0].steps).toEqual([
    { from: "a.ts", to: "b.ts", line: 2 },
    { from: "b.ts", to: "a.ts", line: 1 },
  ]);
});

it("明示された TypeScript 拡張子に別の拡張子を追加して循環に数えない", async () => {
  const previous = new Map([
    ["a.mts", ""],
    ["b.mts.ts", 'import "./a.mts";\n'],
  ]);
  const current = new Map(previous).set("a.mts", 'import "./b.mts";\n');
  const paths = new Set(previous.keys());
  const result = compareSourceCycles(
    await scanStaticReferences(paths, paths, previous),
    await scanStaticReferences(paths, paths, current),
  );
  expect(result.current.unresolved).toBe(1);
  expect(result.introduced.total).toBe(0);
});

it("未解析と参照先の曖昧さを集計し、確認できない循環の解消を報告しない", async () => {
  const previous = new Map([
    ["a.ts", 'import "./b.js";'],
    ["b.ts", 'import "./a.js";'],
    ["broken.ts", "export const = ;"],
    ["link-user.ts", 'import "./link.js";'],
    ...Array.from({ length: 16 }, (_, index): [string, string] => [
      `other-${index}.ts`,
      "export const value = 1;",
    ]),
  ]);
  const current = new Map(previous).set("b.js", "export {};");
  const previousScripts = new Set([...previous.keys(), "unavailable.ts"]);
  const currentScripts = new Set([...current.keys(), "unavailable.ts"]);
  const earlier = await scanStaticReferences(
    new Set([...previousScripts, "link.js"]),
    previousScripts,
    previous,
  );
  const later = await scanStaticReferences(
    new Set([...currentScripts, "link.js"]),
    currentScripts,
    current,
  );
  expect(earlier.coverage).toEqual({
    skipped: 1,
    parseErrors: 1,
    unresolved: 1,
  });
  expect(later.coverage).toEqual({ skipped: 1, parseErrors: 1, unresolved: 2 });
  expect(later.ambiguous.get("a.ts")).toEqual(new Set(["b.ts", "b.js"]));
  expect(later.unscanned).toEqual(new Set(["unavailable.ts", "broken.ts"]));
  expect(compareSourceCycles(earlier, later).resolved).toEqual({
    total: 0,
    paths: [],
  });
});
