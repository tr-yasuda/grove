// @vitest-environment jsdom
import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { createHash, webcrypto } from "node:crypto";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lookupSymbolProject } from "./symbolProject.ts";
import { analyzeConfiguredProject } from "./symbolProjectClient.ts";
import type {
  SymbolLocation,
  SymbolReadReply,
} from "./symbolProjectProtocol.ts";
import { findSymbols } from "./symbols.ts";

vi.mock("./symbolProjectClient.ts", async (importActual) => ({
  ...(await importActual<typeof import("./symbolProjectClient.ts")>()),
  analyzeConfiguredProject: vi.fn(),
}));
const fallback = vi.hoisted(() => ({
  post: vi.fn(),
  dispose: vi.fn(),
  definitions: vi.fn(),
  references: vi.fn(),
}));
vi.mock("monaco-editor/language/typescript/ts.worker.js?worker", () => ({
  default: class {
    postMessage = fallback.post;
  },
}));

const session = "worktree-a";
const path = "app/src/main.ts";
const config = "app/tsconfig.json";
const external = "app/src/文言.ts";
const draft =
  'import { title } from "@/文言";\nexport const current = title();\n';
const saved =
  '\uFEFF// 下の行へ\r\nexport const title = "🪴";\r\n// 次の行\r\n';
const invoke = vi.fn();
const configured = vi.mocked(analyzeConfiguredProject);

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("grove", { invoke });
  invoke.mockImplementation(async (key, _session, filename) => {
    if (key === "read" && filename === external) return saved;
    throw Error(`Unexpected request: ${key} ${filename}`);
  });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function search(overrides: Partial<Parameters<typeof findSymbols>[0]> = {}) {
  return findSymbols({
    lookup: "definition",
    session,
    path,
    files: [path, external],
    text: draft,
    offset: draft.lastIndexOf("title"),
    signal: new AbortController().signal,
    ...overrides,
  });
}

it("未保存の参照の定義を特定し、移動先には BOM と CRLF を含むディスク版を添える", async () => {
  const configFile: SymbolReadReply = {
    status: "file",
    content:
      '{"compilerOptions":{"paths":{"@/*":["./src/*"]}},"include":["src/**/*.ts"]}',
    version: "config-v1",
  };
  configured.mockImplementation((_session, request, _signal, readSource) =>
    lookupSymbolProject(request, ({ kind, path }) =>
      kind === "source"
        ? readSource(path)
        : Promise.resolve(path === config ? configFile : { status: "missing" }),
    ),
  );
  const modelsBefore = editor.getModels();
  const result = await search();
  expect(result).toEqual({
    directory: undefined,
    configPath: config,
    configVersions: expect.arrayContaining([
      { path: config, version: "config-v1" },
    ]),
    missingSources: expect.any(Array),
    unreadable: 0,
    caseConflicts: 0,
    total: 1,
    matches: [
      {
        path: external,
        line: 2,
        column: 14,
        fileVersion: createHash("sha256").update(saved).digest("hex"),
        excerpt: { before: "export const ", match: "title", after: ' = "🪴";' },
        previousLine: "// 下の行へ",
        nextLine: "// 次の行",
      },
    ],
  });
  expect(invoke).toHaveBeenCalledWith("read", session, external);
  expect(invoke).not.toHaveBeenCalledWith("read", session, path);
  expect(editor.getModels()).toEqual(modelsBefore);
});

it("検索中に import 先が作られたときは古い検索結果を破棄して追加のファイルを使う", async () => {
  const newFile = "app/src/new.ts";
  const versions = [{ path: config, version: "config-v1" }];
  const reply = {
    status: "complete" as const,
    configPath: config,
    versions,
    locations: [],
    missingSources: [newFile],
    unreadable: 0,
    caseConflicts: 0,
  };
  configured
    .mockResolvedValueOnce(reply)
    .mockImplementationOnce(async (_session, request, _signal, read) => {
      if (!request.files.includes(newFile))
        throw Error("新しい依存先を検索していません。");
      await read(newFile);
      return {
        ...reply,
        missingSources: [],
        locations: [{ fileName: newFile, textSpan: { start: 13, length: 5 } }],
      };
    });
  invoke.mockImplementation(async (key, _session, ...args) => {
    if (key === "verifySymbolProject")
      return { current: false, added: [newFile], removed: [] };
    if (key === "read" && args[0] === newFile)
      return "export const title = 42;";
    throw Error(`Unexpected request: ${key}`);
  });
  const result = await search();
  expect(invoke).toHaveBeenCalledWith(
    "verifySymbolProject",
    session,
    versions,
    [],
    [newFile],
  );
  expect(result.missingSources).toEqual([]);
  expect(result.matches).toMatchObject([
    { path: newFile, line: 1, column: 14, excerpt: { match: "title" } },
  ]);
});

it("同じ位置への参照を重複させず、作業外と不正な位置を捨てて100件まで順に表示する", async () => {
  const line = "title();\n";
  const text = `${line.repeat(101)}`;
  configured.mockResolvedValueOnce({
    status: "complete",
    configPath: config,
    versions: [],
    unreadable: 0,
    caseConflicts: 0,
    missingSources: [],
    locations: [
      { fileName: "../elsewhere.ts", textSpan: { start: 0, length: 5 } },
      { fileName: path, textSpan: { start: -1, length: 5 } },
      { fileName: path, textSpan: { start: 0, length: 0 } },
      { fileName: path, textSpan: { start: text.length, length: 5 } },
      { fileName: path, textSpan: { start: 0.5, length: 5 } },
      { fileName: path, textSpan: { start: 0, length: 0.5 } },
      { fileName: path, textSpan: { start: 0, length: 5 } },
      ...Array.from({ length: 101 }, (_, index) => ({
        fileName: path,
        textSpan: { start: (100 - index) * line.length, length: 5 },
      })),
    ],
  });
  const result = await search({ lookup: "references", text, offset: 0 });
  expect(result.total).toBe(101);
  expect(
    result.matches.map(({ line, column, fileVersion, excerpt }) => ({
      line,
      column,
      fileVersion,
      match: excerpt.match,
    })),
  ).toEqual(
    Array.from({ length: 100 }, (_, index) => ({
      line: index + 1,
      column: 1,
      fileVersion: undefined,
      match: "title",
    })),
  );
});

it.each([
  ["invalidConfig", /設定に問題があります/],
  ["outsideWorktree", /作業ツリー外のファイル/],
  ["tooLarge", /検索対象が上限を超えました/],
  ["membershipUnknown", /このファイルを含むか確認できませんでした/],
  ["analysisFailed", /コードを解析できませんでした/],
] as const)(
  "設定付きの検索が %s で止まると、別の検索範囲の結果を返さない",
  async (status, error) => {
    configured.mockResolvedValueOnce({ status, path: config });
    await expect(search()).rejects.toThrow(errorWithMessage(error));
    expect(fallback.post).not.toHaveBeenCalled();
  },
);

it("ファイル名に大文字と小文字だけの違いがあるとき、編集中のファイルの定義を誤って案内しない", async () => {
  await expect(search({ files: [path, "app/src/Main.ts"] })).rejects.toThrow(
    errorWithMessage(/大文字・小文字だけが異なる/),
  );
  expect(configured).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

function useFallback(
  definitions: () => (SymbolLocation & { failedAliasResolution?: boolean })[],
  references: () => SymbolLocation[] = () => [],
) {
  configured.mockResolvedValue({
    status: "unconfigured",
    versions: [{ path: config, version: null }],
  });
  fallback.definitions.mockImplementation(async () => definitions());
  fallback.references.mockImplementation(async () => references());
  vi.spyOn(editor, "createWebWorker").mockReturnValue({
    getProxy: async () => ({
      getDefinitionAtPosition: fallback.definitions,
      getReferencesAtPosition: fallback.references,
    }),
    dispose: fallback.dispose,
  } as unknown as ReturnType<typeof editor.createWebWorker>);
}

function library(filename: string) {
  const bundle = fallback.post.mock.calls[1]?.[0]?.extraLibs;
  const matched = Object.keys(bundle ?? {}).find((path) =>
    path.endsWith(`/${filename}`),
  );
  if (!matched)
    throw Error(`テストの Worker が ${filename} を受け取っていません。`);
  return matched;
}

function fallbackTitleLocation(filename: string): SymbolLocation {
  const fileName = library(filename);
  const content: string =
    fallback.post.mock.calls[1][0].extraLibs[fileName].content;
  return {
    fileName,
    textSpan: { start: content.lastIndexOf("title"), length: 5 },
  };
}

it("設定なしの検索では読み込めない別ファイルを省き、参照先と現在の編集にある使用箇所を返す", async () => {
  const old = "app/src/old.ts";
  useFallback(
    () => [fallbackTitleLocation(external)],
    () => [
      fallbackTitleLocation(external),
      fallbackTitleLocation(path),
      { fileName: library(old), textSpan: { start: 0, length: 6 } },
    ],
  );
  const result = await search({
    lookup: "references",
    files: [path, external, old],
  });
  expect(result).toMatchObject({
    total: 2,
    unreadable: 1,
    matches: [
      { path, line: 2, column: 24, excerpt: { match: "title" } },
      { path: external, line: 2, column: 14, excerpt: { match: "title" } },
    ],
  });
  expect(fallback.dispose).toHaveBeenCalledOnce();
});

it("設定のない大きな作業ツリーでは、開いているファイルの周辺に検索を絞る", async () => {
  useFallback(() => []);
  const files = Array.from(
    { length: 256 },
    (_, index) => `tools/task-${index}.ts`,
  );
  const result = await search({ files: [...files, path, external] });
  expect(result).toMatchObject({ directory: "app/", total: 0 });
  expect(invoke).toHaveBeenCalledExactlyOnceWith("read", session, external);
  expect(fallback.dispose).toHaveBeenCalledOnce();
});

it("同じフォルダーの依存先を読み込むと上限を超える場合は、開いている本文だけを検索する", async () => {
  useFallback(() => [fallbackTitleLocation(path)]);
  invoke.mockResolvedValueOnce(" ".repeat(2 * 1024 * 1024));
  const result = await search();
  expect(result).toMatchObject({
    directory: undefined,
    total: 1,
    unreadable: 0,
    matches: [{ path, line: 2, column: 24, excerpt: { match: "title" } }],
  });
  expect(invoke.mock.calls).toEqual([["read", session, external]]);
});

it.each(["definition", "references"] as const)(
  "設定なしの検索で型サービスが %s の候補を返さないときは空の結果を返す",
  async (lookup) => {
    useFallback(() => [fallbackTitleLocation(path)]);
    const withoutMatches =
      lookup === "definition" ? fallback.definitions : fallback.references;
    withoutMatches.mockResolvedValueOnce(undefined);

    const result = await search({ lookup });
    expect(result).toMatchObject({ matches: [], total: 0, unreadable: 0 });
    expect(withoutMatches).toHaveBeenCalledExactlyOnceWith(
      library(path),
      draft.lastIndexOf("title"),
    );
  },
);

it("設定なしで import の解決に失敗したら、参照の検索を続けない", async () => {
  useFallback(() => [
    { ...fallbackTitleLocation(path), failedAliasResolution: true },
  ]);
  const result = await search({ lookup: "references" });
  expect(result.matches).toEqual([]);
  expect(fallback.references).not.toHaveBeenCalled();
  expect(fallback.dispose).toHaveBeenCalledOnce();
});

it("設定のない作業ツリーで容量上限に達すると周辺だけを検索し、大文字と小文字が衝突するファイルを数える", async () => {
  const outside = "elsewhere/large.ts";
  const lowerCase = "app/src/widget.ts";
  const upperCase = "app/src/Widget.ts";
  useFallback(() => [fallbackTitleLocation(external)]);
  invoke.mockImplementation(async (key, _session, filename) => {
    if (key === "read" && filename === external) return saved;
    if (key === "read" && filename === outside)
      return "x".repeat(2 * 1024 * 1024);
    throw Error(`意図しない読み込み ${filename}`);
  });
  const result = await search({
    files: [path, external, lowerCase, upperCase, outside],
  });
  expect(result).toMatchObject({
    directory: "app/",
    unreadable: 0,
    caseConflicts: 2,
    total: 1,
  });
  expect(invoke.mock.calls).toEqual([
    ["read", session, external],
    ["read", session, outside],
  ]);
});

it("容量上限を超えた編集中の本文を Worker に送らない", async () => {
  await expect(
    search({ text: "x".repeat(2 * 1024 * 1024 + 1) }),
  ).rejects.toThrow(
    errorWithMessage(/編集中のファイルが大きすぎて検索できません/),
  );
  expect(configured).not.toHaveBeenCalled();
  expect(fallback.post).not.toHaveBeenCalled();
});

it("設定付きの検索で読めない依存先と容量上限を超えた依存先を区別する", async () => {
  const large = "app/src/large.ts";
  const denied = "app/src/denied.ts";
  invoke.mockImplementation(async (key, _session, filename) => {
    if (key === "read" && filename === large)
      return "x".repeat(2 * 1024 * 1024);
    throw Error("unreadable");
  });
  const replies: SymbolReadReply[] = [];
  configured.mockImplementationOnce(
    async (_session, _request, _signal, read) => {
      replies.push(await read(denied), await read(large));
      return { status: "tooLarge", path: config };
    },
  );
  await expect(search({ files: [path, denied, large] })).rejects.toThrow(
    errorWithMessage(/検索対象が上限を超えました/),
  );
  expect(replies).toEqual([{ status: "unreadable" }, { status: "tooLarge" }]);
});

it("同じ依存先を再参照しても本文を読み直さず、長い前後の行を省略して定義を表示する", async () => {
  const longLine = `// ${"a".repeat(500)}`;
  const declaration = `${longLine}\nexport const title = 1;\n`;
  invoke.mockResolvedValueOnce(declaration);
  const reads: SymbolReadReply[] = [];
  configured.mockImplementationOnce(
    async (_session, _request, _signal, read) => {
      reads.push(await read(external), await read(external));
      return {
        status: "complete",
        configPath: config,
        versions: [],
        missingSources: [],
        unreadable: 0,
        caseConflicts: 0,
        locations: [
          {
            fileName: external,
            textSpan: { start: longLine.length + 14, length: 5 },
          },
        ],
      };
    },
  );
  const result = await search();
  expect(reads).toEqual(
    Array.from({ length: 2 }, () => ({ status: "file", content: declaration })),
  );
  expect(invoke).toHaveBeenCalledExactlyOnceWith("read", session, external);
  expect(result.matches).toMatchObject([
    {
      line: 2,
      column: 14,
      excerpt: { match: "title" },
      previousLine: `// ${"a".repeat(317)}…`,
    },
  ]);
});

it("CRLF と CR が混ざった依存先は正規化後の本文でも検索上限を確認する", async () => {
  const endings = "\r\n\r\n\r\n\rx";
  const raw =
    "x".repeat(2 * 1024 * 1024 - draft.length - endings.length) + endings;
  invoke.mockResolvedValueOnce(raw);
  const reads: SymbolReadReply[] = [];
  configured.mockImplementationOnce(
    async (_session, _request, _signal, read) => {
      reads.push(await read(external));
      return { status: "tooLarge", path: config };
    },
  );
  await expect(search()).rejects.toThrow(
    errorWithMessage(/検索対象が上限を超えました/),
  );
  expect(reads).toEqual([{ status: "tooLarge" }]);
});
