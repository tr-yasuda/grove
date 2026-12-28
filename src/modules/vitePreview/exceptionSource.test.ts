import { describe, expect, it } from "vitest";
import {
  isInlinePreviewMap,
  mappedPreviewSource,
  MAX_PREVIEW_SCRIPT_UNITS,
  previewScriptPath,
} from "./exceptionSource.ts";

const endpoint = {
  origin: "http://127.0.0.1:45901",
  url: "http://127.0.0.1:45901/preview/",
  cwd: "/trees/selected",
  root: "/trees/selected/app",
};

describe("配信元の作業ツリーとパスの照合", () => {
  it.each([
    ["src/%E4%BE%8B%20sample.ts?timestamp=1", "app/src/例 sample.ts"],
    ["@fs/trees/selected/shared.mjs", "shared.mjs"],
  ])("設定した root と base から %s を解決する", (route, path) => {
    expect(previewScriptPath(new URL(route, endpoint.url).href, endpoint)).toBe(
      path,
    );
  });

  it.each([
    "http://127.0.0.1:45902/preview/src/main.ts",
    "http://user@127.0.0.1:45901/preview/src/main.ts",
    "http://127.0.0.1:45901/src/main.ts",
    "@fs/trees/other/app/src/main.ts",
    "@fs/trees/selected-copy/app/src/main.ts",
    "src%2fmain.ts",
    "src%5cmain.ts",
    "src/%00main.ts",
    "src/%FFmain.ts",
    "@fs/trees/selected/.git/src/main.ts",
    "node_modules/dependency/src/main.ts",
    "src/main.vue",
    `${"a".repeat(4096)}.ts`,
  ])("作業先の JavaScript として扱えない %s を除外する", (route) => {
    expect(
      previewScriptPath(new URL(route, endpoint.url).href, endpoint),
    ).toBeUndefined();
  });
});

const original = "const text: string = '例';\nthrow Error(text);\n";
const payload = {
  version: 3,
  sources: ["main.ts"],
  sourcesContent: [original],
  names: [],
  mappings: "AACA",
};
const prefix = "data:application/json;base64,";
const code = "throw Error();\nthrow Error();\n";

function generatedWith(changes: Record<string, unknown> = {}) {
  const encoded = Buffer.from(
    JSON.stringify({ ...payload, ...changes }),
  ).toString("base64");
  return `${code}//# sourceMappingURL=${prefix}${encoded}`;
}

describe("配信本文のインラインマップ", () => {
  function mapped(script: string, line = 0, column = 0) {
    return mappedPreviewSource(
      script,
      "app/src/main.ts",
      endpoint.cwd,
      line,
      column,
    );
  }

  it("元のソースマップの行を 1 始まりで返す", () => {
    expect(mapped(generatedWith())).toMatchObject({ line: 2, column: 1 });
  });

  it("生成コードの同じ行にマッピングがなければ前の行で代用しない", () => {
    expect(mapped(generatedWith(), 1, 0)).toBeUndefined();
  });

  it.each([
    "import.meta.env = {};",
    'import { createHotContext as __vite__createHotContext } from "/@vite/client";',
    'import { injectQuery as __vite__injectQuery } from "/@vite/client";',
    "function __vite__injectQuery() {}\n",
    'import __variableDynamicImportRuntimeHelper from "/dynamic-import-helper.js";',
    'import * as __vite_glob_0_0 from "/src/example.ts";',
  ])("Vite が元のマップに記録せず前置したコードを除外する (%s)", (prefix) => {
    expect(mapped(prefix + generatedWith(), 0, prefix.length)).toBeUndefined();
  });

  it.each([
    {
      label: "元ファイルに別の作業先を指定",
      sources: ["/trees/other/app/src/main.ts"],
    },
    { label: "元ファイルに別のディレクトリーを指定", sources: ["../main.ts"] },
    {
      label: "URL をソースに指定",
      sources: ["https://example.invalid/main.ts"],
    },
    { label: "元の本文がない", sourcesContent: undefined },
    { label: "元の本文が不正な Unicode", sourcesContent: ["\ud800"] },
    { label: "行の区切り方がエディターと異なる", sourcesContent: ["a\u2028b"] },
    { label: "マップが複数ファイルを指定", sources: ["main.ts", "other.ts"] },
    { label: "マップに外部ソースのルートがある", sourceRoot: "file:///tmp" },
    { label: "マップがセクションを指定", sections: [] },
    { label: "マップが非対応のバージョン", version: 4 },
    { label: "不正なマッピング", mappings: "AA A" },
    { label: "マッピングの項目が不足", mappings: "AAA" },
    { label: "マッピングの桁数が過大", mappings: "ggggggggggggAAA" },
    { label: "元の行が負値", mappings: "AADA" },
    { label: "元の列が負値", mappings: "AAAD" },
    { label: "参照するソースの番号が範囲外", mappings: "ACAA" },
    { label: "マッピングが上限超過", mappings: "AAAA".repeat(65_537) },
  ])("$label 場合は位置を返さない", ({ label: _label, ...fields }) => {
    expect(mapped(generatedWith(fields))).toBeUndefined();
  });

  it("最後のマッピングに元の位置がなければ位置を返さない", () => {
    expect(mapped(generatedWith({ mappings: "AAAA,M" }), 0, 6)).toBeUndefined();
  });

  it("BOM と import の書き換えがあっても、維持された行の UTF-16 列へ移動する", () => {
    const original = '\uFEFFimport "./dep.js";\nthrow Error("例");\n';
    const generated = 'import "/dep.js";\nthrow Error("例");\n';
    const identity = {
      ...payload,
      sourcesContent: [original],
      mappings: "AAAA;AACA",
      x_groveViteIdentity: true,
    };
    const body = `${generated}\n//# sourceMappingURL=${prefix}${Buffer.from(JSON.stringify(identity)).toString("base64")}`;
    expect(mapped(body, 1, 6)).toMatchObject({ line: 2, column: 7 });
    expect(
      mapped(body.replace('Error("例")', 'Error("変換")'), 1, 6),
    ).toBeUndefined();
    expect(mapped(`\n${body}`, 1, 6)).toBeUndefined();
    expect(mapped(body, 1, 1000)).toBeUndefined();
  });

  it("本文が外部マップまたは本文を含まない場合は位置を返さない", () => {
    expect(mapped(`${code}//# sourceMappingURL=main.ts.map`)).toBeUndefined();
    expect(mapped(code)).toBeUndefined();
    expect(isInlinePreviewMap("main.ts.map")).toBe(false);
  });

  it("巨大な本文、巨大なインラインマップ、不正な符号化を除外する", () => {
    const oversizedMap = `${prefix}${"A".repeat(1024 * 1024 + 1)}`;
    expect(isInlinePreviewMap(oversizedMap)).toBe(false);
    expect(
      mapped(`${code}//# sourceMappingURL=${oversizedMap}`),
    ).toBeUndefined();
    expect(
      mapped(" ".repeat(MAX_PREVIEW_SCRIPT_UNITS) + generatedWith()),
    ).toBeUndefined();
    expect(mapped(`${code}//# sourceMappingURL=${prefix}??`)).toBeUndefined();
    expect(mapped(`${code}//# sourceMappingURL=${prefix}Zg`)).toBeUndefined();
    expect(
      mapped(`${code}//# sourceMappingURL=${prefix}bm90LWpzb24=`),
    ).toBeUndefined();
  });
});
