import { describe, expect, test, vi } from "vitest";
import {
  lookupSymbolProject,
  type RetainedDiagnosticProject,
} from "./symbolProject.ts";
import type { SymbolRead } from "./symbolProjectProtocol.ts";

function projectLookup(
  files: Record<string, string>,
  path: string,
  lookup: "definition" | "references",
  marker = "title",
  unreadable = new Set<string>(),
  conflictingPaths = new Set<string>(),
) {
  const text = files[path];
  const reads: SymbolRead[] = [];
  const result = lookupSymbolProject(
    {
      lookup,
      path,
      text,
      offset: text.lastIndexOf(marker),
      files: Object.keys(files),
      conflictingPaths,
    },
    async (request) => {
      reads.push(request);
      if (unreadable.has(request.path)) return { status: "unreadable" };
      if (!Object.hasOwn(files, request.path)) return { status: "missing" };
      return {
        status: "file",
        content: files[request.path],
        version: request.path,
      };
    },
  );
  return { result, reads };
}

const mainPath = "app/src/main.ts";
const titleUse =
  'import { title } from "@/labels";\nexport const shown = title();';
const titleDeclaration = 'export const title = () => "Title";';

describe("TypeScript プロジェクトのシンボル検索", () => {
  test("相対 extends の宣言元を使い、明示ファイルと import された依存先から参照を集める", async () => {
    const { result } = projectLookup(
      {
        "app/tsconfig.json":
          '{"extends": ["../config/common", "../config/app.json"]}',
        "config/common.json":
          '{"compilerOptions":{"paths":{"@/*":["../wrong/*"]}}}',
        "config/app.json": `{
          // A file in files remains an entrypoint even if exclude matches it.
          "compilerOptions":{
            "allowJs":true,
            "paths":{
              "@/*":["../wrong/*"],
              "@/labels":["../absent/labels", "../shared/labels", "../wrong/labels"],
            },
          },
          "files":["../app/src/explicit.js"],
          "include":["../app/src/**/*.ts"],
          "exclude":["../app/src/explicit.js","../app/src/ignored.ts","../shared"],
        }`,
        [mainPath]: titleUse,
        "app/src/explicit.js": titleUse,
        "app/src/ignored.ts": titleUse,
        "shared/labels.ts": titleDeclaration,
        "wrong/labels.ts": titleDeclaration,
      },
      mainPath,
      "references",
    );
    const found = await result;
    expect(found.status).toBe("complete");
    if (found.status !== "complete") return;
    expect(new Set(found.locations.map(({ fileName }) => fileName))).toEqual(
      new Set([mainPath, "app/src/explicit.js", "shared/labels.ts"]),
    );
    expect(found.versions).toContainEqual({
      path: "config/common",
      version: null,
    });
    expect(found.versions).toContainEqual({
      path: "config/common.json",
      version: "config/common.json",
    });
  });

  test("継承元の baseUrl から別名の再エクスポートをたどる", async () => {
    const reexports = Object.fromEntries(
      Array.from({ length: 24 }, (_, index) => [
        `app/shared/forward-${index}.ts`,
        index === 23
          ? titleDeclaration
          : `export { title } from "./forward-${index + 1}";`,
      ]),
    );
    const { result } = projectLookup(
      {
        ...reexports,
        "app/tsconfig.json":
          '{"extends":"../config/base.json","files":["./src/main.ts"]}',
        "config/base.json":
          '{"compilerOptions":{"baseUrl":"../app","paths":{"@/labels":["shared/forward-0"]}}}',
        [mainPath]: titleUse,
      },
      mainPath,
      "definition",
    );
    expect(await result).toMatchObject({
      status: "complete",
      locations: [{ fileName: "app/shared/forward-23.ts" }],
    });
  });

  test("対象外の近い設定を飛ばし、対象ファイルを含む親の参照先プロジェクトを使う", async () => {
    const unrelated = Object.fromEntries(
      Array.from({ length: 257 }, (_, index) => [
        `app/src/tasks/tool-${index}.ts`,
        "export {};",
      ]),
    );
    const { result, reads } = projectLookup(
      {
        ...unrelated,
        "tsconfig.json":
          '{"files":[],"references":[{"path":"./app/tsconfig.app.json"}]}',
        "app/tsconfig.app.json":
          '{"files":["./src/main.ts"],"compilerOptions":{"paths":{"@/*":["./shared/*"]}}}',
        "app/src/tsconfig.json":
          '{"include":["tasks/*.ts"],"compilerOptions":{"noResolve":true}}',
        [mainPath]: titleUse,
        "app/shared/labels.ts": titleDeclaration,
      },
      mainPath,
      "definition",
    );
    expect(await result).toMatchObject({
      status: "complete",
      configPath: "app/tsconfig.app.json",
      locations: [{ fileName: "app/shared/labels.ts" }],
    });
    expect(reads).not.toContainEqual(
      expect.objectContaining({ path: expect.stringContaining("/tasks/") }),
    );
  });

  test.each([
    ["循環", '{"extends":"../app/tsconfig.json"}'],
    ["外部ファイル", '{"extends":"../../external.json"}'],
    ["パッケージ設定", '{"extends":"external/tsconfig.json"}'],
    ["存在しない設定", '{"extends":"./missing"}'],
    ["設定ファイルのリンク", '{"extends":"./linked.json"}'],
    [
      "ツリー外の別名",
      '{"compilerOptions":{"paths":{"@/*":["../../external/*","./local/*"]}}}',
    ],
    ["不正なコンパイラー設定", '{"compilerOptions":{"module":7}}'],
    ["ツリー外の基準ディレクトリー", '{"compilerOptions":{"baseUrl":"../.."}}'],
    [
      "ルートを委ねる設定からツリー外の関連プロジェクト",
      '{"files":[],"references":[{"path":"../../outside"}]}',
    ],
  ])("%s を含む設定から移動先を返さない", async (_, config) => {
    const { result, reads } = projectLookup(
      {
        "app/tsconfig.json": config,
        [mainPath]: titleUse,
        "app/local/labels.ts": titleDeclaration,
      },
      mainPath,
      "definition",
      "title",
      new Set(["app/linked.json"]),
    );
    expect(await result).toMatchObject({ status: "invalidConfig" });
    expect(reads.every(({ path }) => !path.startsWith("../"))).toBe(true);
    expect(reads.some(({ kind }) => kind === "source")).toBe(false);
  });

  test.each([false, true])(
    "先に解決されるファイルが読めないとき同名の別ファイルへ移動しない (%s)",
    async (conflict) => {
      const first = "app/first/labels.ts";
      const { result, reads } = projectLookup(
        {
          "app/tsconfig.json":
            '{"compilerOptions":{"paths":{"@/*":["./first/*","./second/*"]}}}',
          [mainPath]: titleUse,
          [first]: titleDeclaration,
          "app/second/labels.ts": titleDeclaration,
        },
        mainPath,
        "definition",
        "title",
        conflict ? new Set() : new Set([first]),
        conflict ? new Set([first]) : new Set(),
      );
      expect(await result).toMatchObject({
        status: "complete",
        locations: [],
        unreadable: conflict ? 0 : 1,
        caseConflicts: conflict ? 1 : 0,
      });
      expect(
        reads.some(({ kind, path }) => kind === "source" && path === first),
      ).toBe(!conflict);
    },
  );

  test("候補ディレクトリの package.json が指定する型定義を優先する", async () => {
    const { result } = projectLookup(
      {
        "app/tsconfig.json":
          '{"compilerOptions":{"paths":{"@/labels":["./labels","./fallback.ts"]}}}',
        [mainPath]: titleUse,
        "app/labels/package.json": '{"types":"../declarations/labels.d.ts"}',
        "app/declarations/labels.d.ts":
          "export declare const title: () => string;",
        "app/fallback.ts": titleDeclaration,
      },
      mainPath,
      "definition",
    );
    expect(await result).toMatchObject({
      status: "complete",
      locations: [{ fileName: "app/declarations/labels.d.ts" }],
    });
  });

  test.each([
    [
      "読み取りに失敗した",
      '{"types":"labels.d.ts"}',
      new Set(["app/labels/package.json"]),
    ],
    ["書式が壊れた", '{"types":', new Set<string>()],
  ])(
    "%s package.json を飛ばして同名の予備候補に移動しない",
    async (_, manifest, unreadable) => {
      const { result, reads } = projectLookup(
        {
          "app/tsconfig.json":
            '{"compilerOptions":{"paths":{"@/labels":["./labels","./fallback.ts"]}}}',
          [mainPath]: titleUse,
          "app/labels/package.json": manifest,
          "app/labels/labels.d.ts": "export declare const title: () => string;",
          "app/fallback.ts": titleDeclaration,
        },
        mainPath,
        "definition",
        "title",
        unreadable,
      );
      expect(await result).toEqual({
        status: "invalidConfig",
        path: "app/labels/package.json",
      });
      expect(reads).toContainEqual({
        kind: "package",
        path: "app/labels/package.json",
      });
      expect(reads).not.toContainEqual({
        kind: "source",
        path: "app/fallback.ts",
      });
    },
  );

  test("パッケージがツリー外を指定すると別名の次候補へ移動しない", async () => {
    const { result } = projectLookup(
      {
        "app/tsconfig.json":
          '{"compilerOptions":{"paths":{"@/labels":["./labels","./fallback.ts"]}}}',
        [mainPath]: titleUse,
        "app/labels/package.json": '{"types":"../../../outside/labels.d.ts"}',
        "app/fallback.ts": titleDeclaration,
      },
      mainPath,
      "definition",
    );
    expect(await result).toEqual({
      status: "outsideWorktree",
      path: "app/labels/package.json",
    });
  });

  test("上限を超えた設定に未確認の import があるとき検索範囲を確定しない", async () => {
    const tools = Object.fromEntries(
      Array.from({ length: 257 }, (_, index) => [
        `app/tools/tool-${index}.ts`,
        index === 256 ? 'import "../src/main";' : "export {};",
      ]),
    );
    const { result } = projectLookup(
      {
        ...tools,
        "tsconfig.json":
          '{"files":["./app/src/main.ts"],"compilerOptions":{"paths":{"@/*":["./wrong/*"]}}}',
        "wrong/labels.ts": titleDeclaration,
        "app/tsconfig.json":
          '{"include":["./tools/*.ts"],"compilerOptions":{"paths":{"@/*":["./shared/*"]}}}',
        [mainPath]: titleUse,
        "app/shared/labels.ts": titleDeclaration,
      },
      mainPath,
      "definition",
    );
    expect(await result).toMatchObject({
      status: "membershipUnknown",
      path: "app/tsconfig.json",
    });
  });

  test("設定に含まれるスクリプト間のグローバル宣言を TypeScript の既定で解決する", async () => {
    const { result } = projectLookup(
      {
        "app/tsconfig.json": '{"files":["./src/main.ts","./src/globals.ts"]}',
        [mainPath]: "title();",
        "app/src/globals.ts": "function title() { return 'Title'; }",
      },
      mainPath,
      "definition",
    );
    expect(await result).toMatchObject({
      status: "complete",
      locations: [{ fileName: "app/src/globals.ts" }],
    });
  });

  test("設定のない作業ツリーを検索し、後から追加された設定を見つけるため調べた場所を返す", async () => {
    const { result, reads } = projectLookup(
      { [mainPath]: titleUse },
      mainPath,
      "definition",
    );
    expect(await result).toEqual({
      status: "unconfigured",
      versions: [
        { path: "app/src/tsconfig.json", version: null },
        { path: "app/tsconfig.json", version: null },
        { path: "tsconfig.json", version: null },
      ],
    });
    expect(reads).toEqual([
      { kind: "config", path: "app/src/tsconfig.json" },
      { kind: "config", path: "app/tsconfig.json" },
      { kind: "config", path: "tsconfig.json" },
    ]);
  });

  test("設定の継承先が多すぎると未確認の設定に従って移動先を選ばない", async () => {
    const bases = Array.from(
      { length: 63 },
      (_, index) => `config/base-${index}.json`,
    );
    const { result, reads } = projectLookup(
      {
        ...Object.fromEntries(bases.map((path) => [path, "{}"])),
        "app/tsconfig.json": JSON.stringify({
          extends: bases.map((path) => `../${path}`),
          files: ["./src/main.ts"],
        }),
        [mainPath]: titleUse,
      },
      mainPath,
      "definition",
    );
    expect(await result).toEqual({
      status: "invalidConfig",
      path: "config/base-62.json",
    });
    expect(reads.map(({ path }) => path)).toEqual([
      "app/src/tsconfig.json",
      "app/tsconfig.json",
      ...bases.slice(0, 62),
    ]);
  });

  test("参照が多く作業ツリーにない候補を追い切れない場合は、一部の結果を完全な検索として返さない", async () => {
    const imports = Array.from(
      { length: 257 },
      (_, index) => `import "./unwritten-${index}";`,
    ).join("\n");
    const { result } = projectLookup(
      {
        "app/tsconfig.json": '{"files":["./src/main.ts"]}',
        [mainPath]: imports + "\nexport const title = 0;",
      },
      mainPath,
      "references",
    );
    expect(await result).toMatchObject({
      status: "tooLarge",
      path: "app/tsconfig.json",
      sources: undefined,
      missingSources: undefined,
    });
  });

  test("ルートファイルが1件でも、そこから読み込む依存ファイルに件数の上限を適用する", async () => {
    const imports = Array.from(
      { length: 256 },
      (_, index) => `./service-${index}`,
    );
    const { result, reads } = projectLookup(
      {
        "app/tsconfig.json": '{"files":["./src/main.ts"]}',
        [mainPath]:
          imports.map((path) => `import "${path}";`).join("\n") +
          "\nexport const title = 0;",
        ...Object.fromEntries(
          imports.map((path) => [`app/src/${path.slice(2)}.ts`, "export {};"]),
        ),
      },
      mainPath,
      "definition",
    );
    expect(await result).toMatchObject({
      status: "tooLarge",
      path: "app/tsconfig.json",
      sources: [],
    });
    expect(reads.some(({ kind }) => kind === "source")).toBe(false);
  });

  test("読み取れない依存先を型がない参照として誤診せず、再確認に必要な版を返す", async () => {
    const file = "app/src/labels.ts";
    const read = vi.fn(async ({ kind, path }: SymbolRead) => {
      if (kind === "config" && path === "app/tsconfig.json")
        return {
          status: "file" as const,
          content: '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}',
          version: "config-1",
        };
      if (kind === "source" && path === file)
        return { status: "unreadable" as const, version: "labels-4" };
      return { status: "missing" as const };
    });
    expect(
      await lookupSymbolProject(
        {
          lookup: "diagnostics",
          path: mainPath,
          text: titleUse,
          files: [mainPath, file],
          conflictingPaths: new Set(),
        },
        read,
      ),
    ).toMatchObject({
      status: "analysisFailed",
      versions: expect.arrayContaining([
        { path: "app/tsconfig.json", version: "config-1" },
      ]),
      sources: [{ path: file, version: "labels-4" }],
    });
    expect(read).toHaveBeenCalledWith({ kind: "source", path: file });
  });

  test("別名から得た型で引数を検査し、標準ライブラリーと周辺の型エラーも扱う", async () => {
    const text = `
      import { title } from "@/labels";
      export const invalidCall = title(42);
      export const invalidAssignment: string = 42;
      console.log(title());
    `;
    const files = {
      "app/tsconfig.json":
        '{"compilerOptions":{"paths":{"@/*":["./shared/*"]}}}',
      "app/shared/labels.ts": titleDeclaration,
      [mainPath]: text,
    };
    const result = await lookupSymbolProject(
      {
        lookup: "diagnostics",
        path: mainPath,
        text,
        files: Object.keys(files),
        conflictingPaths: new Set(),
      },
      async ({ path }) => {
        const content = Reflect.get(files, path);
        return typeof content === "string"
          ? { status: "file", content, version: path }
          : { status: "missing" };
      },
    );
    expect(result).toMatchObject({
      status: "diagnostics",
      diagnostics: [
        { code: 2554, message: "Expected 0 arguments, but got 1." },
        {
          code: 2322,
          message: "Type 'number' is not assignable to type 'string'.",
        },
      ],
    });
  });

  test("編集中の本文だけを差し替えて明示したローカル型を再利用する", async () => {
    const text = "export const value: string = GROVE_ENV;";
    const environmentType = "declare const GROVE_ENV: string;";
    const files = {
      "app/tsconfig.json": JSON.stringify({
        compilerOptions: {
          lib: ["es5"],
          typeRoots: ["./types"],
          types: ["env"],
        },
        files: ["src/main.ts"],
      }),
      "app/types/env/index.d.ts": environmentType,
      [mainPath]: text,
    };
    let retained: RetainedDiagnosticProject | undefined;
    try {
      const result = await lookupSymbolProject(
        {
          lookup: "diagnostics",
          path: mainPath,
          text,
          files: Object.keys(files),
          conflictingPaths: new Set(),
        },
        async ({ path }) => {
          const content = Reflect.get(files, path);
          return typeof content === "string"
            ? { status: "file", content, version: path }
            : { status: "missing" };
        },
        (project) => {
          retained = project;
        },
      );
      expect(result).toMatchObject({ status: "diagnostics", diagnostics: [] });
      const readAgain = vi.fn(async () => ({ status: "missing" as const }));
      expect(
        await retained?.analyze(
          "export const value: number = GROVE_ENV;",
          readAgain,
        ),
      ).toMatchObject({ status: "diagnostics", diagnostics: [{ code: 2322 }] });
      const textAtProjectLimit = text.padEnd(
        2 * 1024 * 1024 - environmentType.length,
      );
      expect(
        await retained?.analyze(textAtProjectLimit, readAgain),
      ).toMatchObject({
        status: "diagnostics",
        diagnostics: [],
      });
      expect(
        await retained?.analyze(textAtProjectLimit + " ", readAgain),
      ).toMatchObject({
        status: "tooLarge",
        path: "app/tsconfig.json",
        sources: [
          {
            path: "app/types/env/index.d.ts",
            version: "app/types/env/index.d.ts",
          },
        ],
      });
      expect(readAgain).not.toHaveBeenCalled();
    } finally {
      retained?.dispose();
    }
  });

  test("NodeNext では package.json の type に従って拡張子なしの別名を解決する", async () => {
    const files = {
      "app/tsconfig.json":
        '{"compilerOptions":{"module":"nodenext","paths":{"@/*":["./shared/*"]}}}',
      [mainPath]: titleUse,
      "app/shared/labels.ts": titleDeclaration,
    };
    const cjs = await projectLookup(files, mainPath, "definition").result;
    const esm = await projectLookup(
      { ...files, "app/package.json": '{"type":"module"}' },
      mainPath,
      "definition",
    ).result;
    expect(cjs).toMatchObject({
      status: "complete",
      locations: [{ fileName: "app/shared/labels.ts" }],
    });
    expect(esm).toMatchObject({
      status: "complete",
      locations: [],
      versions: expect.arrayContaining([
        { path: "app/package.json", version: "app/package.json" },
      ]),
    });
  });
});

describe("同じ作業ツリーの JSX 属性補完", () => {
  function complete(
    path: string,
    markup: string,
    configOptions: object = {},
    extraProps = "",
  ) {
    const parts = markup.split("|");
    expect(parts).toHaveLength(2);
    const prefix = `import { Badge } from "@/Badge";\nimport * as UI from "@/Badge";\nexport const preview = ${parts[0]}`;
    const text = `${prefix}${parts[1]};`;
    const files = {
      [path]: text,
      "src/Badge.tsx": `export function Badge<T = unknown>(props: {
        /** Text announced with the badge. */
        label: string;
        /** Visual tone of the badge. */
        tone?: "info" | "warning";
        ${extraProps}
      }) { return null; }`,
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          jsx: "preserve",
          allowJs: true,
          noLib: true,
          paths: { "@/*": ["./src/*"] },
          ...configOptions,
        },
        include: ["src"],
      }),
    };
    return lookupSymbolProject(
      {
        lookup: "jsxAttributes",
        path,
        text,
        offset: prefix.length,
        files: Object.keys(files),
        conflictingPaths: new Set(),
      },
      async ({ path }) =>
        Object.hasOwn(files, path)
          ? { status: "file", content: files[path], version: path }
          : { status: "missing" },
    );
  }

  test("通常の補完位置では設定や依存ファイルを読み込まない", async () => {
    const path = "src/App.tsx";
    const text = "const value = Math.ro";
    const read = vi.fn(async () => ({
      status: "file" as const,
      content: "{}",
      version: "config-v1",
    }));
    await expect(
      lookupSymbolProject(
        {
          path,
          text,
          files: [path, "src/Badge.tsx"],
          conflictingPaths: new Set(),
          lookup: "jsxAttributes",
          offset: text.length,
        },
        read,
      ),
    ).resolves.toMatchObject({
      status: "jsxAttributes",
      completions: [],
    });
    expect(read).not.toHaveBeenCalled();
  });

  test("TSX の編集中の使い方に合わせ、設定と依存ファイルの版を型・説明と一緒に返す", async () => {
    const result = await complete("src/App.tsx", '<Badge label="new" to| />');
    expect(result).toMatchObject({
      status: "jsxAttributes",
      sources: [{ path: "src/Badge.tsx", version: "src/Badge.tsx" }],
      versions: expect.arrayContaining([
        { path: "tsconfig.json", version: "tsconfig.json" },
      ]),
      completions: [
        {
          name: "tone",
          detail: '(property) tone?: "info" | "warning"',
          documentation: "Visual tone of the badge.",
        },
      ],
    });
  });

  test("allowJs が使える JSX のみ、同じ依存先の属性名を候補にする", async () => {
    await expect(complete("src/App.jsx", "<Badge | />")).resolves.toMatchObject(
      {
        status: "jsxAttributes",
        completions: [{ name: "label" }, { name: "tone" }],
      },
    );
    await expect(
      complete("src/App.jsx", "<Badge | />", { allowJs: false }),
    ).resolves.toMatchObject({ status: "unconfigured" });
  });

  test("メソッド形式で型を宣言したコールバックを属性候補に含める", async () => {
    await expect(
      complete("src/App.tsx", "<Badge on| />", {}, "onAction(): void;"),
    ).resolves.toMatchObject({
      status: "jsxAttributes",
      completions: expect.arrayContaining([
        expect.objectContaining({
          name: "onAction",
          detail: "(method) onAction(): void",
        }),
      ]),
    });
  });

  test("名前空間 import のメンバーからコンポーネントの属性候補を出す", async () => {
    await expect(
      complete("src/App.tsx", "<UI.Badge | />"),
    ).resolves.toMatchObject({
      status: "jsxAttributes",
      completions: [{ name: "label" }, { name: "tone" }],
    });
  });

  test("候補が100件を超えても入力した接頭辞の属性を候補に含める", async () => {
    const properties = Array.from(
      { length: 105 },
      (_, index) => `attribute${index}: string;`,
    ).join("\n");
    const result = await complete(
      "src/App.tsx",
      "<Badge z| />",
      {},
      properties + " zoom: number;",
    );
    expect(result).toMatchObject({ status: "jsxAttributes" });
    if (result.status !== "jsxAttributes") return;
    expect(result.completions).toHaveLength(100);
    expect(result.completions[0]).toMatchObject({
      name: "zoom",
      replacementSpan: { length: 1 },
    });
  });

  test.each([
    "<Badge label={|preview} />",
    "<Badge {...|preview} />",
    '<Badge label="sa|mple" />',
    "<Badge />|",
    "<Ba|dge />",
    "<Missing | />",
    "(() => { const Badge = (props: { local: string }) => null; return <Badge | />; })()",
    "<main | />",
  ])(
    "属性名の補完が適用できない位置では候補を追加しない %s",
    async (markup) => {
      await expect(complete("src/App.tsx", markup)).resolves.toMatchObject({
        status: "jsxAttributes",
        completions: [],
      });
    },
  );

  test.each(["<Badge<{example: string}> | />", "<Badge |"])(
    "型引数の後と閉じる前の属性名を候補にする %s",
    async (markup) => {
      await expect(complete("src/App.tsx", markup)).resolves.toMatchObject({
        status: "jsxAttributes",
        completions: expect.arrayContaining([
          {
            name: "label",
            detail: expect.any(String),
            documentation: expect.any(String),
            sortText: expect.any(String),
            replacementSpan: undefined,
          },
        ]),
      });
    },
  );
});
