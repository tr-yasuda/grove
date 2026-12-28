import { afterEach, expect, it, vi } from "vitest";
import type {
  CancellationToken,
  editor,
  IPosition,
  languages,
} from "monaco-editor/editor/editor.api.js";
import { deferred } from "../../../test/deferred.ts";
import { call } from "../../shared/bridge.ts";
import { registerReactPropsCompletion } from "./reactPropsCompletion.ts";
import { analyzeConfiguredProject } from "./symbolProjectClient.ts";
import {
  PROJECT_UTF16_LIMIT,
  type SymbolProjectResult,
} from "./symbolProjectProtocol.ts";

const monaco = vi.hoisted(() => ({
  register:
    vi.fn<
      (
        selector: unknown,
        provider: languages.CompletionItemProvider,
      ) => { dispose(): void }
    >(),
}));
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  KeyCode: { Space: 10 },
  KeyMod: { CtrlCmd: 2048, WinCtrl: 256 },
  languages: {
    registerCompletionItemProvider: monaco.register,
    CompletionItemKind: { Property: 9 },
  },
}));
vi.mock("./symbolProjectClient.ts", async (original) => ({
  ...(await original<typeof import("./symbolProjectClient.ts")>()),
  analyzeConfiguredProject: vi.fn(),
}));
vi.mock("../../shared/bridge.ts", () => ({ call: vi.fn() }));

const verified = { current: true, added: [], removed: [] };

const result = {
  status: "jsxAttributes",
  versions: [{ path: "tsconfig.json", version: "config-v1" }],
  sources: [{ path: "Badge.tsx", version: "source-v1" }],
  missingSources: ["Badge/index.ts"],
  completions: [
    {
      name: "label",
      detail: "(property) label: string",
      documentation: "Text announced with the badge.",
      sortText: "11",
      replacementSpan: { start: 6, length: 2 },
    },
    {
      name: "tone",
      detail: '(property) tone?: "info" | "warning"',
      documentation: "",
      sortText: "11",
    },
  ],
} satisfies SymbolProjectResult;

function editorFixture(
  path = "App.tsx",
  files: readonly string[] | undefined = [path, "Badge.tsx"],
) {
  const text = "<Badge la />";
  const position = { lineNumber: 1, column: 10 };
  const state = {
    version: 1,
    text,
    offset: 9,
    prefix: "la",
    disposed: false,
    atRequestedPosition: true,
    composing: false,
    selectionEmpty: true,
    count: 1,
    cancelled: false,
    word: { word: "la", startColumn: 8, endColumn: 10 },
  };
  const detachToken = vi.fn();
  const detachProvider = vi.fn();
  const detachAction = vi.fn();
  const hideSuggestions = vi.fn();
  let onSelection = () => {};
  let onComposition = () => {};
  let onCancel = () => {};
  const token: CancellationToken = {
    get isCancellationRequested() {
      return state.cancelled;
    },
    onCancellationRequested: (listener) => {
      onCancel = () => listener(undefined);
      return { dispose: detachToken };
    },
  };
  const model = {
    uri: { scheme: "file" },
    isDisposed: () => state.disposed,
    getLanguageId: () => "typescript",
    getVersionId: () => state.version,
    getValue: () => state.text,
    getWordAtPosition: () => state.word,
    getOffsetAt: () => state.offset,
    getWordUntilPosition: () => ({ word: state.prefix }),
    getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
  } as unknown as editor.ITextModel;
  let action: editor.IActionDescriptor | undefined;
  let provide:
    | languages.CompletionItemProvider["provideCompletionItems"]
    | undefined;
  monaco.register.mockImplementationOnce((_selector, provider) => {
    provide = provider.provideCompletionItems;
    return { dispose: detachProvider };
  });
  const request = (requestModel = model) =>
    provide?.(
      requestModel,
      position as Parameters<NonNullable<typeof provide>>[1],
      { triggerKind: 0 },
      token,
    );
  const pane = {
    get inComposition() {
      return state.composing;
    },
    getPosition: () => ({
      equals: (requested: IPosition) =>
        requested === position && state.atRequestedPosition,
    }),
    getSelections: () =>
      Array.from({ length: state.count }, () => ({
        isEmpty: () => state.selectionEmpty,
      })),
    onDidChangeCursorSelection(listener: () => void) {
      onSelection = listener;
      return { dispose: vi.fn() };
    },
    onDidCompositionStart(listener: () => void) {
      onComposition = listener;
      return { dispose: vi.fn() };
    },
    getContribution: () => ({ cancelSuggestWidget: hideSuggestions }),
    addAction(descriptor: editor.IActionDescriptor) {
      action = descriptor;
      return { dispose: detachAction };
    },
    getAction: () => ({ run: () => request() }),
  } as unknown as editor.IStandaloneCodeEditor;

  const dispose = registerReactPropsCompletion(
    pane,
    model,
    "worktree-b",
    path,
    files,
  );
  return {
    cancel: () => onCancel(),
    request,
    run: () => action?.run(pane),
    dispose,
    state,
    detachAction,
    detachProvider,
    detachToken,
    hideSuggestions,
    addCaret() {
      state.count++;
      onSelection();
    },
    startComposition() {
      state.composing = true;
      onComposition();
    },
  };
}

afterEach(() => vi.resetAllMocks());

it("編集中の文書と選んだ作業先だけを調べ、依存先の版を照合して挿入範囲を返す", async () => {
  vi.mocked(analyzeConfiguredProject).mockImplementationOnce(
    async (_session, _request, _signal, read) => {
      await read("Badge.tsx");
      return result;
    },
  );
  vi.mocked(call)
    .mockResolvedValueOnce({ status: "file", content: "Badge" })
    .mockResolvedValueOnce(verified);
  const fixture = editorFixture();

  await expect(fixture.request()).resolves.toBeUndefined();
  expect(analyzeConfiguredProject).not.toHaveBeenCalled();
  await expect(fixture.run()).resolves.toMatchObject({
    suggestions: [
      {
        label: "label",
        detail: "(property) label: string",
        documentation: "Text announced with the badge.",
        insertText: "label",
        range: {
          startLineNumber: 1,
          endLineNumber: 1,
          startColumn: 7,
          endColumn: 9,
        },
      },
      {
        label: "tone",
        range: {
          startLineNumber: 1,
          endLineNumber: 1,
          startColumn: 8,
          endColumn: 10,
        },
      },
    ],
  });
  expect(analyzeConfiguredProject).toHaveBeenCalledExactlyOnceWith(
    "worktree-b",
    {
      lookup: "jsxAttributes",
      files: ["App.tsx", "Badge.tsx"],
      path: "App.tsx",
      text: "<Badge la />",
      offset: 9,
      conflictingPaths: new Set(),
    },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(vi.mocked(call).mock.calls).toEqual([
    ["readSymbolSource", "worktree-b", "Badge.tsx"],
    [
      "verifySymbolProject",
      "worktree-b",
      result.versions,
      result.sources,
      result.missingSources,
    ],
  ]);
  expect(fixture.detachToken).toHaveBeenCalledOnce();
  fixture.dispose?.();
  expect(fixture.detachAction).toHaveBeenCalledOnce();
  expect(fixture.detachProvider).toHaveBeenCalledOnce();
});

it.each([
  ["const value = <Badge />;\nMath.ro", "ro"],
  ["export const value = lab", "lab"],
])(
  "通常の補完を呼び出しても JSX 用の読み込みを始めない %s",
  async (text, prefix) => {
    const fixture = editorFixture();
    fixture.state.text = text;
    fixture.state.offset = text.length;
    fixture.state.prefix = prefix;

    await expect(fixture.run()).resolves.toBeUndefined();
    expect(analyzeConfiguredProject).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  },
);

it("候補がなかった後に追加された依存ファイルを次の補完に含める", async () => {
  vi.mocked(analyzeConfiguredProject)
    .mockResolvedValueOnce({ ...result, completions: [] })
    .mockResolvedValueOnce(result);
  vi.mocked(call)
    .mockResolvedValueOnce({
      current: false,
      added: ["Badge/index.ts"],
      removed: ["Badge.tsx"],
    })
    .mockResolvedValueOnce(verified);
  const fixture = editorFixture();

  await expect(fixture.run()).resolves.toBeUndefined();
  await expect(fixture.run()).resolves.toMatchObject({
    suggestions: expect.arrayContaining([
      expect.objectContaining({ label: "label" }),
    ]),
  });
  expect(vi.mocked(analyzeConfiguredProject).mock.calls[1][1].files).toEqual([
    "App.tsx",
    "Badge/index.ts",
  ]);
});

it.each([
  [
    "既に入力した本文が変わった",
    (fixture: ReturnType<typeof editorFixture>) => fixture.state.version++,
  ],
  [
    "カーソルが別の位置へ動いた",
    (fixture: ReturnType<typeof editorFixture>) =>
      (fixture.state.atRequestedPosition = false),
  ],
  [
    "別の作業先を開いた",
    (fixture: ReturnType<typeof editorFixture>) => fixture.dispose?.(),
  ],
  [
    "エディターが候補の取得を取り消した",
    (fixture: ReturnType<typeof editorFixture>) => fixture.cancel(),
  ],
  [
    "カーソルを追加した",
    (fixture: ReturnType<typeof editorFixture>) => fixture.addCaret(),
  ],
  [
    "IME 変換を始めた",
    (fixture: ReturnType<typeof editorFixture>) => fixture.startComposition(),
  ],
  [
    "変更通知なしで選択範囲が空でなくなった",
    (fixture: ReturnType<typeof editorFixture>) =>
      (fixture.state.selectionEmpty = false),
  ],
  [
    "開始通知なしで IME が変換中になった",
    (fixture: ReturnType<typeof editorFixture>) =>
      (fixture.state.composing = true),
  ],
  [
    "エディターの文書を閉じた",
    (fixture: ReturnType<typeof editorFixture>) =>
      (fixture.state.disposed = true),
  ],
])("%s後に届いた候補を表示しない", async (_scenario, change) => {
  const checking = deferred<void>();
  const verification = deferred<typeof verified>();
  vi.mocked(analyzeConfiguredProject).mockResolvedValueOnce(result);
  vi.mocked(call).mockImplementationOnce(() => {
    checking.resolve();
    return verification.promise;
  });
  const fixture = editorFixture();
  const pending = fixture.run();
  await checking.promise;
  change(fixture);
  verification.resolve(verified);
  await expect(pending).resolves.toBeUndefined();
  expect(fixture.detachToken).toHaveBeenCalledOnce();
});

it.each(["addCaret", "startComposition"] as const)(
  "属性候補の表示後に入力条件が変わった場合は候補を閉じる %s",
  async (activate) => {
    vi.mocked(analyzeConfiguredProject).mockResolvedValueOnce(result);
    vi.mocked(call).mockResolvedValueOnce(verified);
    const fixture = editorFixture();

    await expect(fixture.run()).resolves.toMatchObject({
      suggestions: expect.arrayContaining([
        expect.objectContaining({ label: "label" }),
      ]),
    });
    fixture[activate]();
    expect(fixture.hideSuggestions).toHaveBeenCalledOnce();
  },
);

it.each([
  [
    "解析が依存先を解決できなかった",
    { status: "unconfigured", versions: [] },
    undefined,
  ],
  [
    "属性名を書く位置にいない",
    { ...result, versions: [], completions: [] },
    undefined,
  ],
  ["属性名の候補がない", { ...result, completions: [] }, verified],
  ["依存ファイルの版が変わった", result, { ...verified, current: false }],
  ["版の照合ができなかった", result, Error("verify failed")],
] satisfies [
  string,
  SymbolProjectResult,
  typeof verified | Error | undefined,
][])(
  "%s場合は JSX 候補を返さない",
  async (_scenario, analyzed, verification) => {
    vi.mocked(analyzeConfiguredProject).mockResolvedValueOnce(analyzed);
    if (verification instanceof Error)
      vi.mocked(call).mockRejectedValueOnce(verification);
    else if (verification) vi.mocked(call).mockResolvedValueOnce(verification);
    const fixture = editorFixture();
    await expect(fixture.run()).resolves.toBeUndefined();
    expect(vi.mocked(call)).toHaveBeenCalledTimes(verification ? 1 : 0);
    expect(fixture.detachToken).toHaveBeenCalledOnce();
  },
);

it("複数箇所の入力と選択範囲、IME 変換中、上限を超える本文を解析しない", async () => {
  const fixture = editorFixture();
  fixture.state.count = 2;
  await expect(fixture.run()).resolves.toBeUndefined();
  fixture.state.count = 1;
  fixture.state.selectionEmpty = false;
  await expect(fixture.run()).resolves.toBeUndefined();
  fixture.state.selectionEmpty = true;
  fixture.state.composing = true;
  await expect(fixture.run()).resolves.toBeUndefined();
  fixture.state.composing = false;
  fixture.state.cancelled = true;
  await expect(fixture.run()).resolves.toBeUndefined();
  fixture.state.cancelled = false;
  fixture.state.text = "x".repeat(PROJECT_UTF16_LIMIT + 1);
  await expect(fixture.run()).resolves.toBeUndefined();
  expect(analyzeConfiguredProject).not.toHaveBeenCalled();
});

it("JSX 以外、作業先の一覧が未取得、対象のパスに大文字小文字が競合する場合は補完を登録しない", () => {
  expect(editorFixture("App.ts").dispose).toBeUndefined();
  expect(
    registerReactPropsCompletion(
      {} as editor.IStandaloneCodeEditor,
      {} as editor.ITextModel,
      "worktree-b",
      "App.tsx",
      undefined,
    ),
  ).toBeUndefined();
  expect(
    editorFixture("App.tsx", ["App.tsx", "app.tsx"]).dispose,
  ).toBeUndefined();
  expect(monaco.register).not.toHaveBeenCalled();
});
