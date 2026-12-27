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
    const files = {
      "app/tsconfig.json":
        '{"compilerOptions":{"typeRoots":["./types"],"types":["env"]}}',
      "app/types/env/index.d.ts": "declare const GROVE_ENV: string;",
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
