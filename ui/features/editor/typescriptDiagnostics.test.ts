import type { editor } from "monaco-editor/editor/editor.api.js";
import type { Diagnostic } from "monaco-editor/languages/features/typescript/register.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { lookupSymbolProject } from "./symbolProject.ts";
import type {
  SymbolProjectRequest,
  SymbolProjectResult,
  SymbolReadReply,
} from "./symbolProjectProtocol.ts";
import { monitorTypeScriptDiagnostics } from "./typescriptDiagnostics.ts";

type WorkerDiagnostic = Omit<Diagnostic, "file" | "start" | "length"> &
  Partial<Pick<Diagnostic, "start" | "length">>;

const monaco = vi.hoisted(() => {
  const nativeWorker = () => ({
    getSyntacticDiagnostics: vi.fn<() => Promise<WorkerDiagnostic[]>>(),
    getSemanticDiagnostics: vi.fn<() => Promise<WorkerDiagnostic[]>>(),
    getSuggestionDiagnostics: vi.fn<() => Promise<WorkerDiagnostic[]>>(),
  });
  return {
    markers:
      vi.fn<
        (
          model: editor.ITextModel,
          owner: string,
          markers: editor.IMarkerData[],
        ) => void
      >(),
    javascript: nativeWorker(),
    typescript: nativeWorker(),
    javascriptOptions: vi.fn(),
    typescriptOptions: vi.fn(),
  };
});

const projectWorker = vi.hoisted(() => ({
  analyze:
    vi.fn<
      (
        session: string,
        request: SymbolProjectRequest,
        signal: AbortSignal,
        readSource: (path: string) => Promise<SymbolReadReply>,
      ) => Promise<SymbolProjectResult>
    >(),
  reset: vi.fn(),
}));

vi.mock("monaco-editor/editor/editor.api.js", () => ({
  editor: { setModelMarkers: monaco.markers },
  MarkerSeverity: { Warning: 4, Error: 8, Hint: 1, Info: 2 },
  MarkerTag: { Unnecessary: 1, Deprecated: 2 },
}));
vi.mock("monaco-editor/languages/features/typescript/register.js", () => ({
  getJavaScriptWorker: async () => async () => monaco.javascript,
  getTypeScriptWorker: async () => async () => monaco.typescript,
  javascriptDefaults: { getDiagnosticsOptions: monaco.javascriptOptions },
  typescriptDefaults: { getDiagnosticsOptions: monaco.typescriptOptions },
}));
vi.mock("./symbolProjectClient.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./symbolProjectClient.ts")>()),
  createSymbolProjectRunner: () => projectWorker,
}));

const cleanups = new Set<() => void>();

beforeEach(() => {
  vi.useFakeTimers();
  for (const worker of [monaco.javascript, monaco.typescript]) {
    worker.getSyntacticDiagnostics.mockResolvedValue([]);
    worker.getSemanticDiagnostics.mockResolvedValue([]);
    worker.getSuggestionDiagnostics.mockResolvedValue([]);
  }
  monaco.javascriptOptions.mockReturnValue({});
  monaco.typescriptOptions.mockReturnValue({});
});
afterEach(() => {
  for (const dispose of cleanups) dispose();
  cleanups.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const mainPath = "src/main.ts";
const configPath = "tsconfig.json";
const dependency = "src/value.ts";
const savedSource =
  'import { amount } from "@/value";\nconst remaining: number = amount;\nexport { remaining };\n';
const config =
  '{"compilerOptions":{"lib":["es5"],"paths":{"@/*":["./src/*"]}},"include":["src/**/*.ts"]}';

function openDocument({
  path = mainPath,
  language = "typescript",
  initialText = savedSource,
  files,
}: {
  path?: string;
  language?: "typescript" | "javascript";
  initialText?: string;
  files?: Record<string, string>;
} = {}) {
  let text = initialText;
  let version = 1;
  const listeners = new Set<() => void>();
  const worktree = new Map(
    Object.entries(files ?? {}).map(([name, content]) => [
      name,
      { content, version: "1" },
    ]),
  );
  const read = async (name: string): Promise<SymbolReadReply> => {
    const file = worktree.get(name);
    return file ? { status: "file", ...file } : { status: "missing" };
  };
  const verify = vi.fn(
    async (
      configs: readonly { path: string; version: string | null }[],
      sources: readonly { path: string; version: string }[],
      missing: readonly string[],
    ) => {
      const added = missing.filter((file) => worktree.has(file));
      const removed = sources
        .filter(({ path }) => !worktree.has(path))
        .map(({ path }) => path);
      return {
        current:
          [...configs, ...sources].every(
            ({ path, version }) =>
              (worktree.get(path)?.version ?? null) === version,
          ) && added.length === 0,
        added,
        removed,
      };
    },
  );
  const invoke = vi.fn(
    async (method: string, _session: string, ...args: unknown[]) => {
      if (method === "readSymbolSource") return read(args[0] as string);
      if (method === "verifySymbolProject")
        return verify(...(args as Parameters<typeof verify>));
      throw Error(`Unexpected IPC method ${method}`);
    },
  );
  vi.stubGlobal("window", { grove: { invoke } });
  projectWorker.analyze.mockImplementation(
    async (_session, request, _signal, readSource) =>
      lookupSymbolProject(request, ({ kind, path }) =>
        kind === "source" ? readSource(path) : read(path),
      ),
  );

  const model = {
    uri: { toString: () => `file:///${path}` },
    getLanguageId: () => language,
    getVersionId: () => version,
    getValue: () => text,
    isDisposed: () => false,
    getPositionAt(offset: number) {
      const lines = text.slice(0, Math.max(0, offset)).split("\n");
      return {
        lineNumber: lines.length,
        column: (lines.at(-1)?.length ?? 0) + 1,
      };
    },
    onDidChangeContent(listener: () => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  } as unknown as editor.ITextModel;
  const stop = monitorTypeScriptDiagnostics(
    model,
    "test-project",
    path,
    files && Object.keys(files),
  );
  cleanups.add(stop);

  return {
    invoke,
    verify,
    markers: () =>
      monaco.markers.mock.calls
        .filter(([forModel]) => forModel === model)
        .at(-1)?.[2],
    edit(next: string) {
      text = next;
      version++;
      for (const listener of listeners) listener();
    },
    file(name: string, content: string) {
      const previous = Number(worktree.get(name)?.version ?? "0");
      worktree.set(name, { content, version: String(previous + 1) });
    },
    deleteFile(name: string) {
      worktree.delete(name);
    },
    close() {
      cleanups.delete(stop);
      stop();
    },
  };
}

it("作業ツリーのパス別名と未保存の本文で型を調べ、位置付きの指摘を問題に表示する", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: 'export const amount = "zero";',
    },
  });
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([
    expect.objectContaining({
      code: "2322",
      message: "Type 'string' is not assignable to type 'number'.",
      startLineNumber: 2,
      startColumn: 7,
      endLineNumber: 2,
      endColumn: 16,
      severity: 8,
    }),
  ]);

  state.edit(savedSource.replace("remaining: number", "remaining: string"));
  expect(state.markers()).toEqual([]);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([]);

  state.file(dependency, "export const amount = 0;");
  await vi.advanceTimersByTimeAsync(1750);
  expect(state.markers()).toEqual([
    expect.objectContaining({
      code: "2322",
      message: "Type 'number' is not assignable to type 'string'.",
    }),
  ]);
});

it("診断の公開前に作業ツリーが変わると古いプロジェクトの指摘を表示しない", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: 'export const amount = "zero";',
    },
  });
  const verification = deferred<{
    current: boolean;
    added: string[];
    removed: string[];
  }>();
  state.verify.mockReturnValueOnce(verification.promise);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([]);
  state.file(dependency, "export const amount = 0;");
  verification.resolve({ current: false, added: [], removed: [] });
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([]);
  expect(
    monaco.markers.mock.calls.flatMap(([, , markers]) => markers),
  ).not.toContainEqual(expect.objectContaining({ code: "2322" }));
});

it("作業ツリーに不足していた import が作られたら診断を更新する", async () => {
  const state = openDocument({
    files: { [mainPath]: savedSource, [configPath]: config },
  });
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([
    expect.objectContaining({
      code: "2307",
      message: expect.stringContaining("@/value"),
    }),
  ]);
  state.file(dependency, "export const amount = 0;");
  await vi.advanceTimersByTimeAsync(1750);
  expect(state.markers()).toEqual([]);
});

it("プロジェクト設定が読めない場合は Monaco の型診断を表示し、直った設定で再検査する", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: '{"extends":"./unavailable"}',
      [dependency]: "export const amount = 0;",
    },
  });
  monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
    {
      code: 2307,
      category: 1,
      messageText: "Cannot find module '@/value'.",
    },
  ]);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2307" })]);
  state.file(configPath, config);
  await vi.advanceTimersByTimeAsync(5250);
  expect(state.markers()).toEqual([]);
});

it("JavaScript の診断設定を尊重し、入れ子の説明と非推奨の位置を表示する", async () => {
  const state = openDocument({
    path: "main.js",
    language: "javascript",
    initialText: "// @ts-check\noldCall();\n",
  });
  monaco.javascriptOptions.mockReturnValue({
    noSyntaxValidation: true,
    noSuggestionDiagnostics: true,
    diagnosticCodesToIgnore: [9000],
  });
  monaco.javascript.getSemanticDiagnostics.mockResolvedValue([
    { code: 9000, category: 0, messageText: "Ignored issue" },
    {
      code: 6387,
      category: 2,
      messageText: {
        messageText: "The signature of oldCall is deprecated.",
        code: 6387,
        category: 2,
        next: [
          { code: 6300, category: 2, messageText: "Call current instead." },
        ],
      },
      start: 13,
      length: 7,
      reportsUnnecessary: true,
      reportsDeprecated: true,
    },
  ]);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([
    {
      code: "6387",
      message:
        "The signature of oldCall is deprecated.\n  Call current instead.",
      severity: 1,
      tags: [1, 2],
      startLineNumber: 2,
      startColumn: 1,
      endLineNumber: 2,
      endColumn: 8,
    },
  ]);
  expect(monaco.javascript.getSyntacticDiagnostics).not.toHaveBeenCalled();
  expect(monaco.javascript.getSuggestionDiagnostics).not.toHaveBeenCalled();
  expect(monaco.typescript.getSemanticDiagnostics).not.toHaveBeenCalled();
});

it("Monaco の複数種類の指摘をまとめ、表示上限を超える指摘を省く", async () => {
  const state = openDocument({ initialText: "invalid();" });
  monaco.typescript.getSyntacticDiagnostics.mockResolvedValue([
    { code: 1001, category: 1, messageText: "Syntax issue" },
  ]);
  monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
    {
      code: 2001,
      category: 0,
      messageText: "Semantic issue",
      start: 2,
      length: 0,
    },
  ]);
  monaco.typescript.getSuggestionDiagnostics.mockResolvedValue(
    Array.from({ length: 100 }, (_, index) => ({
      code: 3000 + index,
      category: 3,
      messageText: `Suggestion ${index}`,
    })),
  );
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toHaveLength(100);
  expect(state.markers()?.slice(0, 3)).toEqual([
    expect.objectContaining({
      code: "1001",
      severity: 8,
      startColumn: 1,
      endColumn: 2,
    }),
    expect.objectContaining({
      code: "2001",
      severity: 4,
      startColumn: 3,
      endColumn: 4,
    }),
    expect.objectContaining({ code: "3000", severity: 2 }),
  ]);
  expect(state.markers()?.at(-1)).toMatchObject({ code: "3097" });
});

it("型の検査が無効な文書では、その位置の構文エラーだけを表示する", async () => {
  monaco.typescriptOptions.mockReturnValue({
    noSemanticValidation: true,
    noSuggestionDiagnostics: true,
  });
  monaco.typescript.getSyntacticDiagnostics.mockResolvedValue([
    {
      code: 1109,
      category: 1,
      start: 15,
      length: 1,
      messageText: "Expression expected.",
    },
  ]);
  monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
    { code: 2322, category: 1, messageText: "Type mismatch." },
  ]);
  const state = openDocument({ initialText: "const amount = ;" });
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([
    {
      code: "1109",
      message: "Expression expected.",
      severity: 8,
      tags: [],
      startLineNumber: 1,
      endLineNumber: 1,
      startColumn: 16,
      endColumn: 17,
    },
  ]);
  expect(monaco.typescript.getSemanticDiagnostics).not.toHaveBeenCalled();
});

it("依存先を合わせた容量が上限を超えても、ファイルの縮小を検知して作業ツリーでの型診断に戻る", async () => {
  const padding = " ".repeat(768 * 1024);
  const state = openDocument({
    initialText:
      'import "./a";\nimport "./b";\n' +
      'import { amount } from "@/value";\n' +
      "export const remaining: number = amount;\n",
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      "src/a.ts": "export {};" + padding,
      "src/b.ts": "export {};" + padding,
      [dependency]: 'export const amount = "zero";' + padding,
    },
  });
  monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
    { code: 2307, category: 1, messageText: "Cannot find module '@/value'." },
  ]);

  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2307" })]);
  expect(state.verify).toHaveBeenCalledWith(
    expect.arrayContaining([{ path: configPath, version: "1" }]),
    expect.arrayContaining([{ path: dependency, version: "1" }]),
    expect.any(Array),
  );

  state.file(dependency, 'export const amount = "zero";');
  await vi.advanceTimersByTimeAsync(2_000);
  expect(state.markers()).toEqual([
    expect.objectContaining({
      code: "2322",
      message: "Type 'string' is not assignable to type 'number'.",
      startLineNumber: 4,
    }),
  ]);
});

it("入力中に遅れて届いた診断を破棄し、現在の本文を再検査する", async () => {
  const state = openDocument({ initialText: "oldCall();" });
  const previous = deferred<WorkerDiagnostic[]>();
  monaco.typescript.getSemanticDiagnostics
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce([
      {
        code: 2304,
        category: 1,
        messageText: "Cannot find name 'newCall'.",
        start: 0,
        length: 7,
      },
    ]);

  await vi.advanceTimersByTimeAsync(250);
  state.edit("newCall();");
  await vi.advanceTimersByTimeAsync(250);
  previous.resolve([
    { code: 2304, category: 1, messageText: "Cannot find name 'oldCall'." },
  ]);
  await vi.advanceTimersByTimeAsync(0);
  expect(state.markers()).toEqual([
    expect.objectContaining({ message: "Cannot find name 'newCall'." }),
  ]);
  expect(
    monaco.markers.mock.calls.flatMap(([, , markers]) => markers),
  ).not.toContainEqual(
    expect.objectContaining({ message: "Cannot find name 'oldCall'." }),
  );
});

it("診断の取得に失敗しても同じ本文で再試行する", async () => {
  const state = openDocument();
  monaco.typescript.getSemanticDiagnostics
    .mockRejectedValueOnce(Error("Worker closed"))
    .mockResolvedValueOnce([
      { code: 2307, category: 1, messageText: "Cannot find imported module." },
    ]);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1750);
  expect(state.markers()).toEqual([
    expect.objectContaining({ message: "Cannot find imported module." }),
  ]);
});

it("ファイルを閉じると診断を消し、遅れて届いた結果を描画しない", async () => {
  const state = openDocument();
  const previous = deferred<WorkerDiagnostic[]>();
  monaco.typescript.getSemanticDiagnostics
    .mockResolvedValueOnce([
      { code: 2307, category: 1, messageText: "Missing module." },
    ])
    .mockReturnValueOnce(previous.promise);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toHaveLength(1);
  state.edit("export {};");
  await vi.advanceTimersByTimeAsync(250);
  state.close();
  const markerWrites = monaco.markers.mock.calls.length;
  expect(state.markers()).toEqual([]);
  previous.resolve([
    { code: 2307, category: 1, messageText: "Stale diagnostic." },
  ]);
  await vi.advanceTimersByTimeAsync(6000);
  expect(monaco.markers).toHaveBeenCalledTimes(markerWrites);
});

it("依存ファイルの削除で解決できなくなった import を表示する", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: "export const amount = 0;",
    },
  });
  await vi.advanceTimersByTimeAsync(3250);
  expect(state.markers()).toEqual([]);
  state.deleteFile(dependency);
  await vi.advanceTimersByTimeAsync(1750);
  expect(state.markers()).toEqual([
    expect.objectContaining({
      code: "2307",
      message: expect.stringContaining("@/value"),
    }),
  ]);
});

it.each(["設定の版付きの失敗応答", "通信切断"])(
  "プロジェクト診断が%sで2回止まっても、本文を編集せずにプロジェクト診断へ戻る",
  async (failure) => {
    const state = openDocument({
      files: {
        [mainPath]: savedSource,
        [configPath]: config,
        [dependency]: "export const amount = 0;",
      },
    });
    if (failure === "設定の版付きの失敗応答") {
      const failed: SymbolProjectResult = {
        status: "analysisFailed",
        versions: [{ path: configPath, version: "1" }],
      };
      projectWorker.analyze
        .mockResolvedValueOnce(failed)
        .mockResolvedValueOnce(failed);
    } else {
      projectWorker.analyze
        .mockRejectedValueOnce(Error("Project worker stopped"))
        .mockRejectedValueOnce(Error("Project worker still unavailable"));
    }
    monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
      { code: 2307, category: 1, messageText: "Cannot find module '@/value'." },
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(projectWorker.analyze).toHaveBeenCalledTimes(1);
    expect(state.markers()).toEqual([
      expect.objectContaining({ code: "2307" }),
    ]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(projectWorker.analyze).toHaveBeenCalledTimes(2);
    expect(state.markers()).toEqual([
      expect.objectContaining({ code: "2307" }),
    ]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.markers()).toEqual([]);
    expect(projectWorker.analyze).toHaveBeenCalledTimes(3);
  },
);

it("作業ツリーの再確認が一時的に失敗したとき、確認前の診断を表示しない", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: 'export const amount = "zero";',
    },
  });
  state.verify.mockRejectedValueOnce(Error("Worktree unavailable"));
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([]);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([
    expect.objectContaining({
      code: "2322",
      message: "Type 'string' is not assignable to type 'number'.",
    }),
  ]);
});

it("プロジェクト解析の上限を超えた本文を Monaco の診断に戻し、短い本文でプロジェクト診断を再開する", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: 'export const amount = "zero";',
    },
  });
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2322" })]);
  monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
    { code: 2307, category: 1, messageText: "Cannot find module '@/value'." },
  ]);
  state.edit(savedSource + " ".repeat(2 * 1024 * 1024));
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2307" })]);
  state.edit(savedSource);
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2322" })]);
});

it("再試行中の編集後に届いたプロジェクト診断を現在の本文に表示しない", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: "export const amount = 0;",
    },
  });
  const versions = [{ path: configPath, version: "1" }];
  const oldDiagnostics = deferred<SymbolProjectResult>();
  projectWorker.analyze
    .mockResolvedValueOnce({ status: "analysisFailed", versions })
    .mockReturnValueOnce(oldDiagnostics.promise);
  await vi.advanceTimersByTimeAsync(5500);
  state.edit(savedSource + "// new version\n");
  await vi.advanceTimersByTimeAsync(250);
  oldDiagnostics.resolve({
    status: "diagnostics",
    versions,
    sources: [],
    missingSources: [],
    diagnostics: [{ code: 2322, category: 1, message: "Old diagnostic." }],
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(state.markers()).toEqual([]);
  expect(
    monaco.markers.mock.calls.flatMap(([, , markers]) => markers),
  ).not.toContainEqual(expect.objectContaining({ message: "Old diagnostic." }));
});

it("再利用した型解析が上限に達したときは現在の import だけで解析し直す", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: "export const amount = 0;",
      "src/next.ts": 'export const amount = "zero";',
    },
  });
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([]);

  projectWorker.analyze.mockResolvedValueOnce({
    status: "tooLarge",
    path: configPath,
  });
  monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
    { code: 2307, category: 1, messageText: "Cannot find module '@/next'." },
  ]);
  state.edit(savedSource.replace("@/value", "@/next"));
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([
    expect.objectContaining({
      code: "2322",
      message: "Type 'string' is not assignable to type 'number'.",
    }),
  ]);
});

it("監視中の古い作業ツリー確認が遅れて届いても新しい本文の診断を消さない", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: "export const amount = 0;",
    },
  });
  await vi.advanceTimersByTimeAsync(250);
  const oldVerification = deferred<{
    current: boolean;
    added: string[];
    removed: string[];
  }>();
  state.verify.mockReturnValueOnce(oldVerification.promise);
  await vi.advanceTimersByTimeAsync(1500);
  state.edit(savedSource.replace("remaining: number", "remaining: string"));
  await vi.advanceTimersByTimeAsync(250);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2322" })]);
  oldVerification.resolve({ current: false, added: [], removed: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2322" })]);
});

it("プロジェクトの本文読み取りは編集中のファイルを含め256件に制限する", async () => {
  const state = openDocument({
    files: { [mainPath]: savedSource, [configPath]: config },
  });
  const dependencyPaths = Array.from(
    { length: 256 },
    (_, index) => `src/dependency-${index}.ts`,
  );
  const reads = deferred<SymbolReadReply[]>();
  projectWorker.analyze.mockImplementationOnce(
    async (_session, _request, _signal, readSource) => {
      reads.resolve(await Promise.all(dependencyPaths.map(readSource)));
      return { status: "tooLarge", path: configPath };
    },
  );
  monaco.typescript.getSemanticDiagnostics.mockResolvedValue([
    { code: 2307, category: 1, messageText: "Cannot find imported module." },
  ]);
  await vi.advanceTimersByTimeAsync(250);
  const replies = await reads.promise;
  expect(replies.slice(0, 255)).toEqual(
    Array.from({ length: 255 }, () => ({ status: "missing" })),
  );
  expect(replies.at(-1)).toEqual({ status: "tooLarge" });
  expect(
    state.invoke.mock.calls.filter(([method]) => method === "readSymbolSource"),
  ).toHaveLength(255);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2307" })]);
});

it("プロジェクトと Monaco の診断が両方失敗しても、間隔を空けてプロジェクト診断を再開する", async () => {
  const state = openDocument({
    files: {
      [mainPath]: savedSource,
      [configPath]: config,
      [dependency]: 'export const amount = "zero";',
    },
  });
  const failure = {
    status: "analysisFailed",
    versions: [{ path: configPath, version: "1" }],
  } satisfies SymbolProjectResult;
  projectWorker.analyze
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce(failure);
  monaco.typescript.getSemanticDiagnostics.mockRejectedValue(
    Error("Monaco diagnostics worker unavailable"),
  );

  await vi.advanceTimersByTimeAsync(5_000);
  expect(projectWorker.analyze).toHaveBeenCalledTimes(1);
  expect(monaco.typescript.getSemanticDiagnostics).toHaveBeenCalledTimes(1);
  expect(state.markers()).toEqual([]);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(projectWorker.analyze).toHaveBeenCalledTimes(2);
  expect(monaco.typescript.getSemanticDiagnostics).toHaveBeenCalledTimes(2);
  expect(state.markers()).toEqual([]);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(projectWorker.analyze).toHaveBeenCalledTimes(3);
  expect(monaco.typescript.getSemanticDiagnostics).toHaveBeenCalledTimes(2);
  expect(state.markers()).toEqual([expect.objectContaining({ code: "2322" })]);
});

it.each([
  { stage: "依存ファイルの版情報がない場合", sources: undefined },
  { stage: "依存ファイルの版情報がある場合", sources: [] },
])(
  "解析失敗時に（$stage）作業ツリーを照合できない場合も、再試行を一定間隔に抑える",
  async ({ sources }) => {
    const state = openDocument({
      files: { [mainPath]: savedSource, [configPath]: config },
    });
    projectWorker.analyze.mockResolvedValue({
      status: "analysisFailed",
      versions: [{ path: configPath, version: "1" }],
      sources,
    });
    state.verify.mockRejectedValue(Error("Worktree unavailable"));

    await vi.advanceTimersByTimeAsync(5_000);
    expect(projectWorker.analyze).toHaveBeenCalledTimes(1);
    expect(state.markers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(projectWorker.analyze).toHaveBeenCalledTimes(2);
    expect(state.markers()).toEqual([]);
    state.close();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(projectWorker.analyze).toHaveBeenCalledTimes(2);
  },
);
