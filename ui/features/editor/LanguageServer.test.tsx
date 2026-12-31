// @vitest-environment jsdom
import type {
  CancellationToken,
  Position,
  editor,
  languages,
} from "monaco-editor/editor/editor.api.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  CallHierarchyNode,
  CallHierarchyResult,
  ConnectionStatus,
  LanguageServerConfig,
  LanguageResult,
  JavaSourceResult,
  Snapshot,
} from "../../../src/modules/lsp/contracts.ts";
import { deferred } from "../../../test/deferred.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { useLanguageServer } from "./LanguageServer.tsx";
import { ConfigureLanguageServer } from "./LanguageServerConfig.tsx";

const monaco = vi.hoisted(() => ({
  markers: vi.fn(),
  completion:
    vi.fn<
      (
        selector: languages.LanguageSelector,
        provider: languages.CompletionItemProvider,
      ) => { dispose: () => void }
    >(),
  hover:
    vi.fn<
      (
        selector: languages.LanguageSelector,
        provider: languages.HoverProvider,
      ) => { dispose: () => void }
    >(),
}));

vi.mock("monaco-editor/editor/editor.api.js", () => ({
  editor: { setModelMarkers: monaco.markers },
  languages: {
    registerCompletionItemProvider: monaco.completion,
    registerHoverProvider: monaco.hover,
    CompletionItemKind: { Text: 18 },
    CompletionItemInsertTextRule: { KeepWhitespace: 1, InsertAsSnippet: 4 },
  },
  MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 },
}));

const config: LanguageServerConfig = {
  executable: "/test/bin/gopls",
  args: [],
  language: "go",
  suffix: ".go",
};
const preview = { token: "launch-1", cwd: "/test/worktree", config };
const connected: ConnectionStatus = {
  state: "connected",
  id: "go-server",
  cwd: preview.cwd,
  config,
  features: ["definition", "references", "completion", "hover"],
};
const range = {
  start: { line: 2, character: 4 },
  end: { line: 2, character: 11 },
};
const source = "package demo\n\nvar _ = Missing\n";
const click = async (
  name: string,
  area: Pick<typeof screen, "getByRole"> = screen,
) =>
  act(async () => {
    fireEvent.click(area.getByRole("button", { name }));
  });
const advance = async (milliseconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(milliseconds));

beforeEach(() => {
  vi.useFakeTimers();
  monaco.completion.mockReturnValue({ dispose: vi.fn() });
  monaco.hover.mockReturnValue({ dispose: vi.fn() });
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function openEditor({
  session,
  path = "main.go",
  editable = true,
  saved = true,
  initialStatus,
  replies = {},
  useServer = useLanguageServer,
}: {
  session: string;
  path?: string;
  editable?: boolean;
  saved?: boolean;
  initialStatus?: ConnectionStatus;
  replies?: Record<string, (...args: unknown[]) => unknown>;
  useServer?: typeof useLanguageServer;
}) {
  let status = initialStatus;
  const invoke = vi.fn(async (name: string, ...args: unknown[]) => {
    if (replies[name]) return replies[name](...args);
    switch (name) {
      case "languageServerStatus":
        return status;
      case "languageServerPrepare":
        return preview;
      case "languageServerStart":
        status = connected;
        return status;
      case "languageServerStop":
        status = undefined;
        return true;
      case "languageServerSync":
        return "synced";
      default:
        return undefined;
    }
  });
  vi.stubGlobal("grove", { invoke, on: () => () => {} });

  let editorText = source;
  let version = 1;
  const listeners = new Set<() => void>();
  const MonacoModel = {
    uri: { scheme: "file" },
    getLanguageId: () => "go",
    getVersionId: () => version,
    getValueLength: () => editorText.length,
    getValue: () => editorText,
    getWordUntilPosition: () => ({ startColumn: 9 }),
    isDisposed: () => false,
    onDidChangeContent: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  const model = MonacoModel as unknown as editor.ITextModel;
  const editorPane = {
    getModel: () => model,
    onDidChangeModel: () => ({ dispose: vi.fn() }),
    getPosition: () => ({ lineNumber: 3, column: 10 }),
    setPosition: vi.fn(),
    revealPositionInCenterIfOutsideViewport: vi.fn(),
    focus: vi.fn(),
    getAction: vi.fn(() => ({ run: completionAction })),
    inComposition: false,
  };
  const completionAction = vi.fn();
  const pane = {
    current: editorPane as unknown as editor.IStandaloneCodeEditor,
  };
  const openLocation = vi.fn<OpenEditorLocation>().mockResolvedValue(true);
  let save: ((model: editor.ITextModel, version: number) => void) | undefined;
  function EditorHarness() {
    const tools = useServer(
      session,
      path,
      "go",
      editable,
      pane,
      openLocation,
      saved,
    );
    save = tools.saved;
    return (
      <>
        {tools.toolbar}
        {tools.panel}
        {tools.dialog}
      </>
    );
  }
  const view = render(<EditorHarness />);
  return {
    view,
    invoke,
    model,
    editorPane,
    openLocation,
    completionAction,
    edit(text: string) {
      act(() => {
        editorText = text;
        version++;
        for (const listener of listeners) listener();
      });
    },
    saved(savedVersion = version) {
      act(() => save?.(model, savedVersion));
    },
  };
}

async function reviewLaunch() {
  await click("言語サーバーを設定");
  fireEvent.change(
    screen.getByRole("textbox", { name: "実行ファイルの絶対パス" }),
    {
      target: { value: config.executable },
    },
  );
  await click("実行内容を確認");
}

const callHierarchyRoot = {
  id: "root-token",
  key: "demo.method",
  name: "method",
  path: "main.go",
  sites: [],
};
const callHierarchyTarget = {
  path: "other.go",
  version: "a".repeat(64),
  range: range,
};
const callHierarchyChild = {
  id: "caller-token",
  key: "demo.run",
  name: "run",
  path: "other.go",
  sites: [{ target: callHierarchyTarget, text: "    method()" }],
};
const callHierarchyConnection: ConnectionStatus = {
  ...connected,
  features: [...connected.features, "callHierarchy"],
};

it("呼び出し階層の全候補を除外した場合は対象がないと断定しない", async () => {
  openEditor({
    session: "excluded-calls",
    initialStatus: callHierarchyConnection,
    replies: {
      languageServerCallHierarchy: () => ({
        kind: "calls",
        items: [],
        excluded: true,
      }),
    },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  expect(screen.getByText(/確認できない項目/)).toBeTruthy();
  expect(
    screen.queryByText(/この位置に呼び出し階層の対象がありません/),
  ).toBeNull();
});

it("カーソル位置から呼び出し階層を開き、展開した枝の呼び出し行を読める", async () => {
  const { invoke, openLocation } = openEditor({
    session: "call-hierarchy",
    initialStatus: callHierarchyConnection,
    replies: {
      languageServerCallHierarchy: (_session, _connection, _snapshot, query) =>
        (query as { kind: string }).kind === "prepare"
          ? { kind: "calls", items: [callHierarchyRoot], excluded: false }
          : { kind: "calls", items: [callHierarchyChild], excluded: false },
    },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  const panel = within(screen.getByRole("region", { name: "呼び出し階層" }));
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCallHierarchy",
    "call-hierarchy",
    "go-server",
    { path: "main.go", view: expect.any(Number), version: 1, text: source },
    { kind: "prepare", position: { line: 2, character: 9 } },
    expect.any(String),
  );
  expect(
    invoke.mock.calls.filter(([key]) => key === "languageServerCallHierarchy"),
  ).toHaveLength(1);
  expect(
    panel.getByRole("button", {
      name: "method を展開",
      description: "main.go",
    }),
  ).toBeTruthy();
  await click("method を展開", panel);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCallHierarchy",
    "call-hierarchy",
    "go-server",
    { path: "main.go", view: expect.any(Number), version: 1, text: source },
    { kind: "incoming", id: "root-token" },
    expect.any(String),
  );
  await click("呼び出し箇所 other.go:3:5", panel);
  expect(panel.getByText("method()")).toBeTruthy();
  expect(openLocation).not.toHaveBeenCalled();
  await click("呼び出し箇所を開く", panel);
  expect(openLocation).toHaveBeenCalledWith(
    {
      session: "call-hierarchy",
      path: "other.go",
      line: 3,
      column: 5,
      version: callHierarchyTarget.version,
    },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it("展開した枝だけをたどり、再帰を示して折りたたみと方向の切り替えができる", async () => {
  const response = {
    prepare: [callHierarchyRoot],
    incoming: [callHierarchyChild],
    outgoing: [
      {
        ...callHierarchyChild,
        id: "library-token",
        key: "external",
        name: "libraryMethod",
        path: "demo.library",
        external: true,
      },
    ],
  };
  const { invoke } = openEditor({
    session: "hierarchy-directions",
    initialStatus: callHierarchyConnection,
    replies: {
      languageServerCallHierarchy: (
        _session,
        _connection,
        _snapshot,
        request,
      ) => {
        const { kind, id } = request as {
          kind: keyof typeof response;
          id?: string;
        };
        return {
          kind: "calls",
          items:
            id === "caller-token"
              ? [{ ...callHierarchyRoot, id: "recursive-token" }]
              : response[kind],
          excluded: false,
        };
      },
    },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  const panel = within(screen.getByRole("region", { name: "呼び出し階層" }));
  const queries = () =>
    invoke.mock.calls
      .filter(([key]) => key === "languageServerCallHierarchy")
      .map((args) => args[4]);
  await click("method を展開", panel);
  await click("run を展開", panel);
  expect(queries()).toEqual([
    { kind: "prepare", position: { line: 2, character: 9 } },
    { kind: "incoming", id: "root-token" },
    { kind: "incoming", id: "caller-token" },
  ]);
  expect(panel.getByText("再帰")).toBeTruthy();
  expect(panel.queryByRole("button", { name: "method を展開" })).toBeNull();
  await click("method を折りたたむ", panel);
  expect(panel.queryByText("run")).toBeNull();
  await click("method を展開", panel);
  expect(panel.getByText("再帰")).toBeTruthy();
  expect(queries()).toHaveLength(3);

  await click("呼び出し先", panel);
  expect(panel.queryByText("run")).toBeNull();
  await click("method を展開", panel);
  expect(queries().at(-1)).toEqual({ kind: "outgoing", id: "root-token" });
  expect(panel.getByText("libraryMethod")).toBeTruthy();
  expect(panel.getByText("依存ライブラリー")).toBeTruthy();
  expect(
    panel.queryByRole("button", { name: "libraryMethod を展開" }),
  ).toBeNull();
  expect(
    panel.getByRole("button", { name: "呼び出し箇所 other.go:3:5" }),
  ).toBeTruthy();
  await click("呼び出し元", panel);
  expect(panel.getByText("再帰")).toBeTruthy();
  expect(queries()).toHaveLength(4);
});

it("古い枝の照会を中止し、更新後の版に結果を書き戻さない", async () => {
  const pending = deferred<unknown>();
  const search = vi
    .fn()
    .mockReturnValueOnce({
      kind: "calls",
      items: [callHierarchyRoot],
      excluded: false,
    })
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce({
      kind: "calls",
      items: [{ ...callHierarchyRoot, name: "fresh" }],
      excluded: false,
    });
  const { invoke, edit } = openEditor({
    session: "hierarchy-edit",
    initialStatus: callHierarchyConnection,
    replies: { languageServerCallHierarchy: search },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  const panel = within(screen.getByRole("region", { name: "呼び出し階層" }));
  await click("method を展開", panel);
  const token = search.mock.calls[1][4];
  edit(source + "// changed");
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelQuery",
    "hierarchy-edit",
    "go-server",
    token,
  );
  expect(panel.getByText(/呼び出し階層を更新/)).toBeTruthy();
  await click("更新", panel);
  expect(search).toHaveBeenLastCalledWith(
    "hierarchy-edit",
    "go-server",
    {
      path: "main.go",
      view: expect.any(Number),
      version: 2,
      text: source + "// changed",
    },
    { kind: "prepare", position: { line: 2, character: 9 } },
    expect.any(String),
  );
  await act(() =>
    pending.resolve({
      kind: "calls",
      items: [callHierarchyChild],
      excluded: false,
    }),
  );
  expect(panel.getByRole("button", { name: "fresh を展開" })).toBeTruthy();
  expect(panel.queryByText("run")).toBeNull();
});

it("応答待ちを中止でき、IME 変換中の Esc はパネルを閉じない", async () => {
  const pending = deferred<unknown>();
  const search = vi.fn().mockReturnValue(pending.promise);
  const { invoke, editorPane } = openEditor({
    session: "hierarchy-cancel",
    initialStatus: callHierarchyConnection,
    replies: { languageServerCallHierarchy: search },
  });
  await click("言語サーバー");
  editorPane.inComposition = true;
  await click("呼び出し階層");
  expect(search).not.toHaveBeenCalled();
  editorPane.inComposition = false;
  await click("呼び出し階層");
  const region = screen.getByRole("region", { name: "呼び出し階層" });
  const panel = within(region);
  const token = search.mock.calls[0][4];
  await click("中止", panel);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelQuery",
    "hierarchy-cancel",
    "go-server",
    token,
  );
  await act(() =>
    pending.resolve({
      kind: "calls",
      items: [callHierarchyRoot],
      excluded: false,
    }),
  );
  expect(panel.queryByText("method")).toBeNull();
  fireEvent.keyDown(region, { key: "Escape", isComposing: true });
  expect(screen.getByRole("region", { name: "呼び出し階層" })).toBe(region);
  fireEvent.keyDown(region, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "呼び出し階層" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "呼び出し階層" }),
  );
});

it("同じ行の複数の呼び出しから選んだ範囲を強調し、未保存の間は移動しない", async () => {
  const line = "x=method()+method();";
  const sites = [2, 11].map((character) => ({
    target: {
      path: "main.go",
      version: "b".repeat(64),
      range: {
        start: { line: 2, character },
        end: { line: 2, character: character + 6 },
      },
    },
    text: line,
    previewRange: { start: character, end: character + 6 },
  }));
  const { openLocation } = openEditor({
    session: "hierarchy-preview",
    initialStatus: callHierarchyConnection,
    saved: false,
    replies: {
      languageServerCallHierarchy: (
        _session,
        _connection,
        _snapshot,
        query,
      ) => ({
        kind: "calls",
        items:
          (query as { kind: string }).kind === "prepare"
            ? [callHierarchyRoot]
            : [{ ...callHierarchyChild, sites }],
        excluded: false,
      }),
    },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  await click("method を展開");
  await click("呼び出し箇所 main.go:3:3");
  const preview = () =>
    screen.getByRole("region", { name: "呼び出し行のプレビュー" });
  expect(document.activeElement).toBe(preview());
  expect(preview().querySelector("mark")?.previousSibling?.textContent).toBe(
    "x=",
  );
  expect(preview().querySelector("mark")?.textContent).toBe("method");

  await click("呼び出し箇所 main.go:3:12");
  expect(document.activeElement).toBe(preview());
  expect(preview().querySelector("mark")?.previousSibling?.textContent).toBe(
    "x=method()+",
  );
  expect(preview().querySelector("mark")?.textContent).toBe("method");
  expect(within(preview()).getByText(/保存してから/)).toBeTruthy();
  await click("呼び出し箇所を開く", within(preview()));
  expect(openLocation).not.toHaveBeenCalled();
});

it("接続を取り替えた場合に照会を中止し、古い結果を表示しない", async () => {
  const pending = deferred<unknown>();
  let status = callHierarchyConnection;
  const search = vi.fn().mockReturnValue(pending.promise);
  const { invoke } = openEditor({
    session: "hierarchy-connection",
    replies: {
      languageServerStatus: () => status,
      languageServerCallHierarchy: search,
    },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  const token = search.mock.calls[0][4];
  status = { ...connected, id: "new-server" };
  await advance(500);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelQuery",
    "hierarchy-connection",
    "go-server",
    token,
  );
  await act(() =>
    pending.resolve({
      kind: "calls",
      items: [callHierarchyRoot],
      excluded: false,
    }),
  );
  expect(screen.queryByRole("region", { name: "呼び出し階層" })).toBeNull();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "呼び出し階層" })
      .disabled,
  ).toBe(true);
  expect(search).toHaveBeenCalledTimes(1);
});

it("本文を変更せずカーソルを動かしたときも更新は現在の位置を調べる", async () => {
  const search = vi.fn().mockReturnValue({
    kind: "calls",
    items: [callHierarchyRoot],
    excluded: false,
  });
  const { editorPane } = openEditor({
    session: "hierarchy-refresh-caret",
    initialStatus: callHierarchyConnection,
    replies: { languageServerCallHierarchy: search },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  editorPane.getPosition = () => ({ lineNumber: 2, column: 1 });
  await click(
    "更新",
    within(screen.getByRole("region", { name: "呼び出し階層" })),
  );
  expect(search.mock.calls.map((args) => args[2].version)).toEqual([1, 1]);
  expect(search.mock.calls.map((args) => args[3])).toEqual([
    { kind: "prepare", position: { line: 2, character: 9 } },
    { kind: "prepare", position: { line: 1, character: 0 } },
  ]);
});

function hierarchyCalls(...items: CallHierarchyNode[]): CallHierarchyResult {
  return { kind: "calls", items, excluded: false };
}

it("照会中に祖先を折りたたむと子の照会と移動を中止し、開き直した子だけ照会する", async () => {
  const pendingChild = deferred<CallHierarchyResult>();
  const pendingMove = deferred<boolean>();
  const cachedRoot = { ...callHierarchyRoot, id: "cached", name: "cached" };
  const otherRoot = { ...callHierarchyRoot, id: "other", name: "other" };
  const search = vi
    .fn()
    .mockReturnValueOnce(
      hierarchyCalls(callHierarchyRoot, cachedRoot, otherRoot),
    )
    .mockReturnValueOnce(hierarchyCalls())
    .mockReturnValueOnce(hierarchyCalls(callHierarchyChild))
    .mockReturnValueOnce(pendingChild.promise)
    .mockReturnValueOnce(hierarchyCalls());
  const { invoke, openLocation } = openEditor({
    session: "hierarchy-collapse",
    initialStatus: callHierarchyConnection,
    replies: { languageServerCallHierarchy: search },
  });
  openLocation.mockReturnValueOnce(pendingMove.promise);
  await click("言語サーバー");
  await click("呼び出し階層");
  const panel = within(screen.getByRole("region", { name: "呼び出し階層" }));
  await click("cached を展開", panel);
  await click("cached を折りたたむ", panel);
  await click("method を展開", panel);
  await click("呼び出し箇所 other.go:3:5", panel);
  await click("呼び出し箇所を開く", panel);
  await click("run を展開", panel);

  const [location, , moveSignal, report] = openLocation.mock.calls[0];
  expect(location.path).toBe("other.go");
  expect(moveSignal.aborted).toBe(false);
  expect(
    panel
      .getByRole("button", { name: "other を展開" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  await click("other を展開", panel);
  await click("cached を展開", panel);
  await click("更新", panel);
  expect(
    panel.getByRole("button", { name: "cached を折りたたむ" }),
  ).toBeTruthy();
  expect(search).toHaveBeenCalledTimes(4);

  await click("method を折りたたむ", panel);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelQuery",
    "hierarchy-collapse",
    "go-server",
    search.mock.calls[3][4],
  );
  expect(moveSignal.aborted).toBe(true);
  expect(
    panel.queryByRole("region", { name: "呼び出し行のプレビュー" }),
  ).toBeNull();
  await act(() => {
    report?.("古い移動エラー");
    pendingMove.resolve(false);
    pendingChild.resolve(hierarchyCalls(otherRoot));
  });
  expect(panel.queryByText("古い移動エラー")).toBeNull();

  await click("method を展開", panel);
  expect(search).toHaveBeenCalledTimes(4);
  expect(panel.getAllByText("other")).toHaveLength(1);
  await click("run を展開", panel);
  expect(search).toHaveBeenLastCalledWith(
    "hierarchy-collapse",
    "go-server",
    expect.objectContaining({ path: "main.go", version: 1 }),
    { kind: "incoming", id: "caller-token" },
    expect.any(String),
  );
  expect(panel.queryByRole("button", { name: "中止" })).toBeNull();
  expect(panel.getAllByText("呼び出しは見つかりませんでした。")).toHaveLength(
    2,
  );
});

it("方向を切り替えると処理中の照会を中止し、取得済みの枝は方向ごとに残す", async () => {
  const pendingCallees = deferred<CallHierarchyResult>();
  const search = vi
    .fn()
    .mockReturnValueOnce(hierarchyCalls(callHierarchyRoot))
    .mockReturnValueOnce(hierarchyCalls(callHierarchyChild))
    .mockReturnValueOnce(pendingCallees.promise)
    .mockReturnValueOnce(hierarchyCalls());
  const { invoke } = openEditor({
    session: "hierarchy-switch-pending",
    initialStatus: callHierarchyConnection,
    replies: { languageServerCallHierarchy: search },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  const panel = within(screen.getByRole("region", { name: "呼び出し階層" }));
  await click("method を展開", panel);
  await click("呼び出し先", panel);
  await click("method を展開", panel);
  await click("呼び出し先", panel);
  expect(panel.getByRole("button", { name: "中止" })).toBeTruthy();
  await click("呼び出し元", panel);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelQuery",
    "hierarchy-switch-pending",
    "go-server",
    search.mock.calls[2][4],
  );
  expect(panel.getByRole("button", { name: "run を展開" })).toBeTruthy();
  expect(search).toHaveBeenCalledTimes(3);

  await act(() => pendingCallees.resolve(hierarchyCalls(callHierarchyChild)));
  await click("呼び出し先", panel);
  expect(panel.queryByRole("button", { name: "run を展開" })).toBeNull();
  await click("method を展開", panel);
  expect(search.mock.calls[3][3]).toEqual({
    kind: "outgoing",
    id: "root-token",
  });
  expect(panel.getByText("呼び出しは見つかりませんでした。")).toBeTruthy();
});

it("照会を拒否されたときは更新でき、失効した枝からは操作を続けられない", async () => {
  const search = vi
    .fn()
    .mockRejectedValueOnce(Error("language server transport failed"))
    .mockReturnValueOnce(
      hierarchyCalls({ ...callHierarchyRoot, detail: "demo.Package" }),
    )
    .mockReturnValueOnce({ kind: "stale" })
    .mockReturnValueOnce(hierarchyCalls());
  openEditor({
    session: "hierarchy-retry",
    initialStatus: callHierarchyConnection,
    replies: { languageServerCallHierarchy: search },
  });
  await click("言語サーバー");
  await click("呼び出し階層");
  const region = screen.getByRole("region", { name: "呼び出し階層" });
  const panel = within(region);
  expect(panel.getByRole("alert").textContent).toMatch(
    /応答を取得できませんでした/,
  );
  await click("更新", panel);
  const expand = panel.getByRole("button", {
    name: "method を展開",
    description: "demo.Package main.go",
  });
  expand.focus();
  await click("method を展開", panel);
  expect(panel.getByRole("alert").textContent).toMatch(
    /検索対象が変わりました/,
  );
  expect(document.activeElement).toBe(region);
  expect(
    panel.queryByRole("button", { name: "method を折りたたむ" }),
  ).toBeNull();

  await click("更新", panel);
  expect(
    panel.getByText("この位置に呼び出し階層の対象がありません。"),
  ).toBeTruthy();
  expect(panel.queryByRole("alert")).toBeNull();
});

it("移動要求を重複させず、移動に失敗しても同じプレビューから再試行できる", async () => {
  const pendingMove = deferred<boolean>();
  const { editorPane, openLocation } = openEditor({
    session: "hierarchy-move-retry",
    initialStatus: callHierarchyConnection,
    replies: {
      languageServerCallHierarchy: (_session, _connection, _snapshot, query) =>
        hierarchyCalls(
          (query as { kind: string }).kind === "prepare"
            ? callHierarchyRoot
            : callHierarchyChild,
        ),
    },
  });
  openLocation
    .mockReturnValueOnce(pendingMove.promise)
    .mockRejectedValueOnce(Error("file lookup failed"));
  await click("言語サーバー");
  await click("呼び出し階層");
  const panel = within(screen.getByRole("region", { name: "呼び出し階層" }));
  await click("method を展開", panel);
  editorPane.inComposition = true;
  await click("run を展開", panel);
  await click("呼び出し先", panel);
  await click("呼び出し箇所 other.go:3:5", panel);
  expect(panel.getByRole("button", { name: "run を展開" })).toBeTruthy();
  expect(
    panel
      .getByRole("button", { name: "呼び出し元" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    panel.queryByRole("region", { name: "呼び出し行のプレビュー" }),
  ).toBeNull();
  editorPane.inComposition = false;
  await click("呼び出し箇所 other.go:3:5", panel);

  const preview = within(
    panel.getByRole("region", { name: "呼び出し行のプレビュー" }),
  );
  await click("呼び出し箇所を開く", preview);
  await click("呼び出し箇所を開く", preview);
  expect(openLocation).toHaveBeenCalledTimes(1);
  await act(() => {
    openLocation.mock.calls[0][3]?.("移動先のファイルが変わりました。");
    pendingMove.resolve(false);
  });
  expect(preview.getByRole("alert").textContent).toBe(
    "移動先のファイルが変わりました。",
  );
  expect(preview.getByText("method()")).toBeTruthy();
  await click("呼び出し箇所を開く", preview);
  expect(preview.getByRole("alert").textContent).toMatch(
    /呼び出し箇所を開けませんでした/,
  );
  await click("呼び出し箇所を開く", preview);
  expect(preview.queryByRole("alert")).toBeNull();
  expect(editorPane.focus).toHaveBeenCalled();
});

it("JDT LS がプロジェクトを読み込むまで呼び出し階層の照会を始めない", async () => {
  const loading: ConnectionStatus = {
    state: "connected",
    id: "java-server",
    cwd: preview.cwd,
    config: {
      executable: "/test/bin/jdtls",
      args: [],
      language: "java",
      suffix: ".java",
      jdtBuild: true,
    },
    features: ["callHierarchy"],
    jdtBuild: "loading",
  };
  let status = loading;
  const search = vi.fn().mockReturnValue({
    kind: "calls",
    items: [callHierarchyRoot],
    excluded: false,
  });
  openEditor({
    session: "hierarchy-jdt-loading",
    path: "App.java",
    replies: {
      languageServerStatus: () => status,
      languageServerCallHierarchy: search,
    },
  });
  await click("言語サーバー");
  const hierarchy = screen.getByRole<HTMLButtonElement>("button", {
    name: "呼び出し階層",
  });
  expect(hierarchy.disabled).toBe(true);
  expect(
    screen.getByText(/プロジェクトを読み込んだ後に呼び出し階層/),
  ).toBeTruthy();
  await click("呼び出し階層");
  expect(search).not.toHaveBeenCalled();

  status = { ...loading, jdtBuild: "ready" };
  await advance(500);
  expect(hierarchy.disabled).toBe(false);
  expect(search).not.toHaveBeenCalled();
  await click("呼び出し階層");
  expect(search).toHaveBeenCalledTimes(1);
  expect(
    within(screen.getByRole("region", { name: "呼び出し階層" })).getByRole(
      "button",
      { name: "method を展開" },
    ),
  ).toBeTruthy();
});

it("Tailwind の CSS と作業ツリーを確認してから起動する", async () => {
  const tailwind = {
    executable: "/test/bin/tailwindcss-language-server",
    args: ["--stdio"],
    language: "typescriptreact",
    suffix: ".tsx",
    tailwindStylesheet: "styles/main.css",
  };
  const { invoke } = openEditor({
    session: "tailwind",
    path: "Card.tsx",
    replies: {
      languageServerPrepare: () => ({ ...preview, config: tailwind }),
    },
  });

  await click("言語サーバー");
  await click("言語サーバーを設定");
  const form = within(
    screen.getByRole("dialog", { name: "言語サーバーを設定" }),
  );
  fireEvent.click(form.getByRole("checkbox", { name: "Tailwind CSS v4" }));
  fireEvent.change(
    form.getByRole("textbox", { name: "実行ファイルの絶対パス" }),
    {
      target: { value: tailwind.executable },
    },
  );
  fireEvent.change(
    form.getByRole("textbox", { name: "Tailwind CSS の相対パス" }),
    {
      target: { value: tailwind.tailwindStylesheet },
    },
  );
  await click("実行内容を確認", form);

  const confirmation = within(
    screen.getByRole("dialog", { name: "言語サーバーの起動を確認" }),
  );
  expect(confirmation.getByText(tailwind.tailwindStylesheet)).toBeTruthy();
  expect(confirmation.getByText(preview.cwd)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerPrepare",
    "tailwind",
    tailwind,
  );
  expect(invoke.mock.calls.map(([method]) => method)).not.toContain(
    "languageServerStart",
  );
  await click("標準入出力で起動", confirmation);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerStart",
    "tailwind",
    preview.token,
  );
});

it.each([
  ["tailwindProjectUnavailable", "Tailwind CSS を初期化できませんでした。"],
  [
    "tailwindResponseTooLarge",
    "Tailwind CSS の応答が 7 MiB を超えたため停止しました。",
  ],
  ["changed", "作業ツリー、実行ファイル、または指定した CSS が変わりました。"],
] as const)(
  "Tailwind の停止理由 %s を示し、設定から起動し直せる",
  async (reason, message) => {
    openEditor({
      session: "tailwind-failed",
      path: "index.html",
      initialStatus: {
        ...connected,
        config: {
          ...config,
          language: "typescriptreact",
          suffix: ".tsx",
          tailwindStylesheet: "styles/main.css",
        },
        state: "failed",
        reason,
      },
    });
    await click("言語サーバー");
    expect(screen.getByText(message, { exact: false })).toBeTruthy();
    await click("言語サーバーを設定");
    const form = within(
      screen.getByRole("dialog", { name: "言語サーバーを設定" }),
    );
    expect(
      form.getByRole<HTMLInputElement>("checkbox", { name: "Tailwind CSS v4" })
        .checked,
    ).toBe(true);
    expect(
      form.getByRole<HTMLInputElement>("textbox", {
        name: "Tailwind CSS の相対パス",
      }).value,
    ).toBe("styles/main.css");
  },
);

it("Angular の作業範囲を確認画面で示し、許可後にだけ接続する", async () => {
  const angular = {
    executable: "/test/bin/ngserver",
    args: ["--stdio"],
    language: "typescript",
    suffix: ".ts",
    angularProject: "packages/client",
  };
  const { invoke } = openEditor({
    session: "angular-confirmation",
    path: "packages/client/main.html",
    replies: { languageServerPrepare: () => ({ ...preview, config: angular }) },
  });
  await click("言語サーバー");
  await click("言語サーバーを設定");
  const form = within(
    screen.getByRole("dialog", { name: "言語サーバーを設定" }),
  );
  fireEvent.click(
    form.getByRole("checkbox", { name: "Angular Language Service" }),
  );
  fireEvent.change(
    form.getByRole("textbox", { name: "実行ファイルの絶対パス" }),
    {
      target: { value: angular.executable },
    },
  );
  fireEvent.change(
    form.getByRole("textbox", { name: "引数（JSON 文字列の配列）" }),
    {
      target: { value: JSON.stringify(angular.args) },
    },
  );
  fireEvent.change(
    form.getByRole("textbox", { name: "Angular プロジェクトの相対パス" }),
    {
      target: { value: angular.angularProject },
    },
  );
  await click("実行内容を確認", form);
  const confirmation = within(
    screen.getByRole("dialog", { name: "言語サーバーの起動を確認" }),
  );
  expect(confirmation.getByText("packages/client")).toBeTruthy();
  expect(
    confirmation.getByText("TypeScript (.ts) / HTML (.html)"),
  ).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerPrepare",
    "angular-confirmation",
    angular,
  );
  expect(invoke).not.toHaveBeenCalledWith(
    "languageServerStart",
    "angular-confirmation",
    preview.token,
  );
  await click("標準入出力で起動", confirmation);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerStart",
    "angular-confirmation",
    preview.token,
  );
});

it("通常の HTML に Angular の操作を表示しない", async () => {
  const status: ConnectionStatus = {
    ...connected,
    config: {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: "client",
    },
  };
  const { invoke } = openEditor({
    session: "ordinary-html",
    path: "client/index.html",
    initialStatus: status,
    replies: { languageServerSync: () => "unsupported" },
  });
  await click("言語サーバー");
  await advance(5);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerSync",
    "ordinary-html",
    status.id,
    expect.objectContaining({ path: "client/index.html" }),
  );
  expect(
    screen.getByText(
      "このファイルを Angular の対象として確認できません。使用元を変更した場合は開き直してください。",
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "定義を検索" })).toBeNull();
});

it("Angular の参照を検索した時点で使用元が失効したら開き直しを案内する", async () => {
  const status: ConnectionStatus = {
    ...connected,
    config: {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: "client",
    },
  };
  openEditor({
    session: "angular-owner-changed",
    path: "client/widget.html",
    initialStatus: status,
    replies: { languageServerQuery: () => ({ kind: "unsupported" }) },
  });
  await click("言語サーバー");
  await advance(5);
  await click("参照を検索");
  expect(
    screen.getByText(/使用元を変更した場合は開き直してください/),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "参照を検索" })).toBeNull();
});

it("Angular の使用元が失効すると古い診断のマーカーを消す", async () => {
  const status: ConnectionStatus = {
    ...connected,
    config: {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: "client",
    },
  };
  let expired = false;
  const { model } = openEditor({
    session: "angular-diagnostics-stale",
    path: "client/widget.html",
    initialStatus: status,
    replies: {
      languageServerDiagnostics: () => ({
        revision: 1,
        state: expired
          ? { kind: "unsupported" }
          : {
              kind: "results",
              total: 1,
              issues: [{ range, message: "Template issue", severity: 1 }],
            },
      }),
    },
  });
  await click("言語サーバー");
  await advance(5);
  expect(screen.getByRole("button", { name: /Template issue/ })).toBeTruthy();
  expired = true;
  await advance(500);
  expect(screen.queryByRole("button", { name: /Template issue/ })).toBeNull();
  expect(
    screen.getByText(/使用元を変更した場合は開き直してください/),
  ).toBeTruthy();
  expect(monaco.markers).toHaveBeenLastCalledWith(
    model,
    "grove.languageServer",
    [],
  );
});

it("Angular の照合中に保存した本文をサーバー側で通知対象か判定できる", async () => {
  const waiting = deferred<string>();
  const status: ConnectionStatus = {
    ...connected,
    config: {
      ...config,
      language: "typescript",
      suffix: ".ts",
      angularProject: "client",
    },
  };
  const { invoke, saved } = openEditor({
    session: "angular-save",
    path: "client/widget.html",
    initialStatus: status,
    replies: { languageServerSync: () => waiting.promise },
  });
  await click("言語サーバー");
  await advance(5);
  expect(
    screen.getByText("Angular の対象ファイルか確認しています…"),
  ).toBeTruthy();
  saved();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerSaved",
    "angular-save",
    status.id,
    expect.objectContaining({ path: "client/widget.html", version: 1 }),
  );
  await act(async () => waiting.resolve("synced"));
});

it("存在しない Angular プロジェクトを指定すると修正する入力欄を案内する", async () => {
  openEditor({
    session: "angular-invalid-project",
    path: "not-present/widget.html",
    replies: {
      languageServerPrepare: () => Promise.reject(new Error("missing project")),
    },
  });
  await click("言語サーバー");
  await click("言語サーバーを設定");
  const form = within(
    screen.getByRole("dialog", { name: "言語サーバーを設定" }),
  );
  fireEvent.click(
    form.getByRole("checkbox", { name: "Angular Language Service" }),
  );
  fireEvent.change(
    form.getByRole("textbox", { name: "実行ファイルの絶対パス" }),
    {
      target: { value: "/test/bin/ngserver" },
    },
  );
  fireEvent.change(
    form.getByRole("textbox", { name: "Angular プロジェクトの相対パス" }),
    {
      target: { value: "not-present" },
    },
  );
  await click("実行内容を確認", form);
  expect(form.getByRole("alert").textContent).toContain(
    "Angular プロジェクトの相対パスを確認してください",
  );
});

it("作業ツリーと実行内容を確認してから起動し、停止後はもう一度確認する", async () => {
  const { invoke, editorPane } = openEditor({ session: "approval" });
  await click("言語サーバー");
  expect(screen.getByText("未接続")).toBeTruthy();

  await reviewLaunch();
  const confirmation = within(
    screen.getByRole("dialog", { name: "言語サーバーの起動を確認" }),
  );
  expect(confirmation.getByText(preview.cwd)).toBeTruthy();
  expect(confirmation.getByText(config.executable)).toBeTruthy();
  expect(confirmation.getByText(/未保存の分も含めて送ります/)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerPrepare",
    "approval",
    config,
  );
  expect(invoke).not.toHaveBeenCalledWith(
    "languageServerStart",
    expect.anything(),
    expect.anything(),
  );

  await click("キャンセル", confirmation);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelPrepare",
    "approval",
    preview.token,
  );
  await reviewLaunch();
  await click("標準入出力で起動");
  expect(invoke).toHaveBeenCalledWith(
    "languageServerStart",
    "approval",
    preview.token,
  );
  expect(screen.getByText("接続済み")).toBeTruthy();
  await click("言語サーバーを停止");
  expect(invoke).toHaveBeenCalledWith(
    "languageServerStop",
    "approval",
    connected.id,
  );
  expect(screen.getByText("未接続")).toBeTruthy();

  await click("言語サーバーを設定");
  expect(
    screen.getByRole<HTMLInputElement>("textbox", {
      name: "実行ファイルの絶対パス",
    }).value,
  ).toBe(config.executable);
  expect(screen.queryByRole("button", { name: "標準入出力で起動" })).toBeNull();
  await click("キャンセル");
  await click("言語サーバー");
  expect(editorPane.focus).toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "言語サーバー" })).toBeNull();
});

it("閉じた確認画面に後から届いた起動許可を破棄する", async () => {
  const pending = deferred<typeof preview>();
  const { invoke } = openEditor({
    session: "cancel-prepare",
    replies: { languageServerPrepare: () => pending.promise },
  });
  await click("言語サーバー");
  await reviewLaunch();
  await click("キャンセル");
  await act(() => pending.resolve(preview));
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelPrepare",
    "cancel-prepare",
    preview.token,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    invoke.mock.calls.some(([name]) => name === "languageServerStart"),
  ).toBe(false);
});

it("文字列以外の起動引数を拒否し、修正後は確認画面で実行内容を照合できる", async () => {
  const requested = {
    executable: "/test/bin/server",
    args: ["--module", "注文受付", '--quoted="line"'],
    language: "custom-go",
    suffix: ".query.go",
  };
  const confirmation = deferred<typeof preview>();
  const { invoke } = openEditor({
    session: "custom-schema",
    replies: { languageServerPrepare: () => confirmation.promise },
  });
  await click("言語サーバー");
  await click("言語サーバーを設定");
  const fields = within(
    screen.getByRole("dialog", { name: "言語サーバーを設定" }),
  );
  const change = (label: string, value: string) =>
    fireEvent.change(fields.getByRole("textbox", { name: label }), {
      target: { value },
    });
  change("実行ファイルの絶対パス", requested.executable);
  change("LSP 言語 ID", requested.language);
  change("ファイル名の末尾", requested.suffix);

  for (const invalid of [
    '["--module"',
    '{"module":"orders"}',
    '["--module",7]',
  ]) {
    change("引数（JSON 文字列の配列）", invalid);
    await click("実行内容を確認", fields);
    expect(fields.getByRole("alert").textContent).toContain(
      '引数は ["引数1", "引数2"] の形式で入力してください。',
    );
  }
  expect(
    invoke.mock.calls.filter(([method]) => method === "languageServerPrepare"),
  ).toEqual([]);

  change("引数（JSON 文字列の配列）", JSON.stringify(requested.args));
  await click("実行内容を確認", fields);
  expect(fields.queryByRole("alert")).toBeNull();
  expect(
    fields.getByRole<HTMLInputElement>("textbox", {
      name: "実行ファイルの絶対パス",
    }).disabled,
  ).toBe(true);
  expect(
    invoke.mock.calls.filter(([method]) => method === "languageServerPrepare"),
  ).toEqual([["languageServerPrepare", "custom-schema", requested]]);

  await act(() => confirmation.resolve({ ...preview, config: requested }));
  const reviewed = within(
    screen.getByRole("dialog", { name: "言語サーバーの起動を確認" }),
  );
  for (const value of [
    requested.executable,
    JSON.stringify(requested.args),
    requested.language,
    requested.suffix,
  ]) {
    expect(reviewed.getByText(value).textContent).toBe(value);
  }
  expect(
    invoke.mock.calls.filter(([method]) => method === "languageServerStart"),
  ).toEqual([]);
  await click("標準入出力で起動", reviewed);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerStart",
    "custom-schema",
    "launch-1",
  );
});

it("起動内容を確認できない場合と起動に失敗した場合に再確認できる", async () => {
  const prepare = vi
    .fn()
    .mockRejectedValueOnce(Error("missing"))
    .mockResolvedValue(preview);
  const { invoke } = openEditor({
    session: "launch-error",
    replies: {
      languageServerPrepare: prepare,
      languageServerStart: () => Promise.reject(Error("unavailable")),
    },
  });
  await click("言語サーバー");
  await reviewLaunch();
  expect(screen.getByRole("alert").textContent).toContain(
    "起動内容を確認できません。",
  );
  await click("実行内容を確認");
  await click("標準入出力で起動");
  expect(screen.getByRole("alert").textContent).toContain(
    "起動できませんでした。",
  );
  await click("言語サーバーを設定");
  expect(screen.getByRole("button", { name: "実行内容を確認" })).toBeTruthy();
  expect(
    invoke.mock.calls.filter(([name]) => name === "languageServerStart"),
  ).toHaveLength(1);
});

it.each([
  ["changed", "作業ツリーまたは実行ファイルが変わりました。"],
  ["unsupported", "このサーバーは UTF-16 または文書同期に対応していません。"],
  ["protocol", "言語サーバーとの通信に失敗しました。"],
  ["timeout", "言語サーバーの初期化が時間切れになりました。"],
  ["ended", "言語サーバーが終了しました。"],
] as const)(
  "接続が %s で終了すると原因を示して設定を開き直せる",
  async (reason, message) => {
    openEditor({
      session: reason,
      initialStatus: { ...connected, state: "failed", reason },
    });
    await click("言語サーバー");
    expect(screen.getByRole("status").textContent).toContain(message);
    expect(
      screen.getByRole("button", { name: "言語サーバーを設定" }),
    ).toBeTruthy();
  },
);

it("対象外のファイルや読み取り専用の画面はサーバーと同期しない", async () => {
  const { invoke, view } = openEditor({
    session: "mismatch",
    path: "README.md",
    initialStatus: connected,
  });
  await click("言語サーバー");
  await advance(0);
  expect(screen.getByText("対象は .go ファイルです。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "定義を検索" })).toBeNull();
  expect(
    invoke.mock.calls.some(([name]) => name === "languageServerSync"),
  ).toBe(false);
  view.unmount();

  const readonly = openEditor({
    session: "readonly",
    editable: false,
    initialStatus: connected,
  });
  expect(screen.queryByRole("button", { name: "言語サーバー" })).toBeNull();
  expect(readonly.invoke).not.toHaveBeenCalled();
});

it("未保存の本文を同期し、最新版の診断から正しい位置に移動する", async () => {
  const oldReply = deferred<unknown>();
  const diagnostics = vi
    .fn()
    .mockReturnValueOnce(oldReply.promise)
    .mockResolvedValueOnce({ revision: 1, state: { kind: "unversioned" } })
    .mockResolvedValueOnce({
      revision: 2,
      state: {
        kind: "results",
        total: 1,
        issues: [{ range, severity: 1, message: "Missing is undefined" }],
      },
    });
  const state = openEditor({
    session: "diagnostics",
    initialStatus: connected,
    replies: { languageServerDiagnostics: diagnostics },
  });
  await click("言語サーバー");
  await advance(0);
  const draft = source + "// 未保存\n";
  state.edit(draft);
  await advance(180);
  expect(state.invoke).toHaveBeenCalledWith(
    "languageServerSync",
    "diagnostics",
    connected.id,
    expect.objectContaining({ text: draft, version: 2 }),
  );
  await act(() =>
    oldReply.resolve({
      revision: 99,
      state: {
        kind: "results",
        total: 1,
        issues: [{ range, severity: 2, message: "旧版の診断" }],
      },
    }),
  );
  expect(screen.queryByRole("button", { name: /旧版の診断/ })).toBeNull();
  expect(screen.getByText("現在の本文の診断を待っています。")).toBeTruthy();
  await advance(500);
  expect(
    screen.getByText("サーバーが診断に本文の版を付けていません。"),
  ).toBeTruthy();
  await advance(500);
  expect(screen.getByText("診断 1 件")).toBeTruthy();
  await click("3:5 Missing is undefined");
  expect(state.editorPane.setPosition).toHaveBeenCalledWith({
    lineNumber: 3,
    column: 5,
  });
  expect(state.editorPane.focus).toHaveBeenCalled();
  expect(monaco.markers).toHaveBeenLastCalledWith(
    state.model,
    expect.any(String),
    [expect.objectContaining({ message: "Missing is undefined" })],
  );

  state.saved(1);
  expect(
    state.invoke.mock.calls.some(([name]) => name === "languageServerSaved"),
  ).toBe(false);
  state.saved(2);
  expect(state.invoke).toHaveBeenCalledWith(
    "languageServerSaved",
    "diagnostics",
    connected.id,
    expect.objectContaining({ text: draft, version: 2 }),
  );
  state.edit("package demo\n");
  expect(
    screen.queryByRole("button", { name: /Missing is undefined/ }),
  ).toBeNull();
  expect(monaco.markers).toHaveBeenLastCalledWith(
    state.model,
    expect.any(String),
    [],
  );
});

it.each([
  ["UTF-16 の長さが上限を超える", "a".repeat(1024 * 1024 + 1)],
  ["UTF-8 に変換した長さが上限を超える", "あ".repeat(350_000)],
  ["単独のサロゲートを含む", "package demo\n\ud800"],
  ["NUL を含む", "package demo\n\0"],
])(
  "本文が%sときに同期を止め、編集中の本文を修正すると再開する",
  async (_reason, rejectedText) => {
    const state = openEditor({
      session: "buffer-limit",
      initialStatus: connected,
    });
    await click("言語サーバー");
    await advance(0);
    state.invoke.mockClear();
    state.edit(rejectedText);
    await advance(180);
    expect(screen.getByRole("alert").textContent).toContain(
      "1 MiB 以下の UTF-8",
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "定義を検索" })
        .disabled,
    ).toBe(true);
    expect(
      state.invoke.mock.calls.some(([name]) => name === "languageServerSync"),
    ).toBe(false);
    expect(state.invoke).toHaveBeenCalledWith(
      "languageServerClose",
      "buffer-limit",
      connected.id,
      expect.any(Number),
    );
    state.edit(source);
    await advance(180);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(state.invoke).toHaveBeenCalledWith(
      "languageServerSync",
      "buffer-limit",
      connected.id,
      expect.objectContaining({ text: source }),
    );
  },
);

const javaConnection: ConnectionStatus = {
  ...connected,
  id: "jdt-server",
  config: { ...config, language: "java", suffix: ".java" },
};

it("未保存の Java に留まって定義先の読み取り専用の本文を開き、閉じると候補に戻る", async () => {
  const dependency =
    "package lib;\n\nclass Library {\n    int answer() { return 42; }\n}";
  const target = {
    id: "library-definition",
    label: "library.jar/lib/Library.java",
    range,
  };
  const state = openEditor({
    session: "java-definition",
    path: "Caller.java",
    initialStatus: javaConnection,
    replies: {
      languageServerQuery: () => ({
        kind: "definition",
        targets: [{ path: "Other.java", range }],
        javaTargets: [target],
        excluded: false,
      }),
      languageServerJavaSource: () => ({
        kind: "source",
        text: dependency,
        range,
      }),
    },
  });
  const draft = "class Caller { int x = Library.answer(); } // draft";
  await click("言語サーバー");
  state.edit(draft);
  await click("定義を検索");
  const navigate = deferred<boolean>();
  state.openLocation.mockReturnValueOnce(navigate.promise);
  await click("Other.java:3:5");
  const signal = state.openLocation.mock.calls[0]?.[2];
  expect(signal?.aborted).toBe(false);
  expect(
    screen.queryByText("作業ツリー内に移動先が見つかりませんでした。"),
  ).toBeNull();
  const option = screen.getByRole("button", {
    name: "library.jar/lib/Library.java:3:5",
  });
  await click("library.jar/lib/Library.java:3:5");
  const preview = within(
    screen.getByRole("region", { name: "依存クラスの内容" }),
  );
  expect(preview.getByText("読み取り専用")).toBeTruthy();
  expect(preview.getByText(/answer\(\) \{ return 42/)).toBeTruthy();
  expect(state.invoke).toHaveBeenCalledWith(
    "languageServerJavaSource",
    "java-definition",
    "jdt-server",
    "library-definition",
    expect.any(String),
  );
  expect(state.openLocation).toHaveBeenCalledTimes(1);
  expect(signal?.aborted).toBe(true);
  await act(() => navigate.resolve(false));
  expect(state.model.getValue()).toBe(draft);
  await click("閉じる", preview);
  expect(screen.queryByRole("region", { name: "依存クラスの内容" })).toBeNull();
  expect(document.activeElement).toBe(option);
});

it("定義の位置が不明なクラスでは候補に行番号を付けず本文の先頭行も強調しない", async () => {
  const target = { id: "binary-class", label: "lib.jar/lib/Binary.class" };
  openEditor({
    session: "java-no-position",
    path: "Caller.java",
    initialStatus: javaConnection,
    replies: {
      languageServerQuery: () => ({
        kind: "definition",
        targets: [],
        javaTargets: [target],
        excluded: false,
      }),
      languageServerJavaSource: () => ({
        kind: "source",
        text: "package lib;\nclass Binary {}",
      }),
    },
  });
  await click("言語サーバー");
  await click("定義を検索");
  const option = screen.getByRole("button", { name: target.label });
  await act(() => {
    fireEvent.click(option);
  });
  const contents = screen.getByRole("region", { name: "Java の本文" });
  expect(contents.textContent).toBe("package lib;\nclass Binary {}");
  expect(contents.querySelector("mark")).toBeNull();
});

it("依存クラスの候補を選び直したときは先に選んだ候補の遅い応答を表示しない", async () => {
  const slow = deferred<JavaSourceResult>();
  const first = { id: "one", label: "lib-one.jar/lib/Library.java", range };
  const second = { id: "two", label: "lib-two.jar/lib/Library.java", range };
  const state = openEditor({
    session: "java-new-selection",
    path: "Caller.java",
    initialStatus: javaConnection,
    replies: {
      languageServerQuery: () => ({
        kind: "definition",
        targets: [],
        javaTargets: [first, second],
        excluded: false,
      }),
      languageServerJavaSource: (_session, _connection, target) =>
        target === first.id
          ? slow.promise
          : { kind: "source", text: "package lib;\n\n// newer source", range },
    },
  });
  await click("言語サーバー");
  await click("定義を検索");
  await click("lib-one.jar/lib/Library.java:3:5");
  const firstRequest = state.invoke.mock.calls.find(
    ([method]) => method === "languageServerJavaSource",
  );
  expect(screen.getByText("クラスの内容を取得しています…")).toBeTruthy();
  await click("lib-two.jar/lib/Library.java:3:5");
  await act(() =>
    slow.resolve({
      kind: "source",
      text: "package lib;\n\n// old source",
      range,
    }),
  );
  expect(state.invoke).toHaveBeenCalledWith(
    "languageServerCancelQuery",
    "java-new-selection",
    "jdt-server",
    firstRequest?.at(-1),
  );
  const preview = within(
    screen.getByRole("region", { name: "依存クラスの内容" }),
  );
  expect(preview.getByText("// newer source")).toBeTruthy();
  expect(preview.queryByText("// old source")).toBeNull();
  expect(state.model.getValue()).toBe(source);
});

it("依存クラスの読み込みが失敗しても候補からやり直せ、編集中のファイルも保つ", async () => {
  const target = { id: "error", label: "lib.jar/lib/Library.java", range };
  const request = vi
    .fn()
    .mockRejectedValueOnce(Error("connection failure"))
    .mockResolvedValueOnce({
      kind: "source",
      text: "\n\n// working source",
      range,
    });
  const state = openEditor({
    session: "java-retry",
    path: "Caller.java",
    initialStatus: javaConnection,
    replies: {
      languageServerQuery: () => ({
        kind: "definition",
        targets: [],
        javaTargets: [target],
        excluded: false,
      }),
      languageServerJavaSource: request,
    },
  });
  await click("言語サーバー");
  state.edit("class Caller { int value = Library.answer(); } // unsaved");
  await click("定義を検索");
  await click("lib.jar/lib/Library.java:3:5");
  const preview = screen.getByRole("region", { name: "依存クラスの内容" });
  expect(within(preview).getByRole("alert").textContent).toContain(
    "クラスの内容を取得できませんでした。",
  );
  fireEvent.keyDown(preview, { key: "Escape", isComposing: true });
  expect(screen.queryByRole("region", { name: "依存クラスの内容" })).toBe(
    preview,
  );
  fireEvent.keyDown(preview, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "依存クラスの内容" })).toBeNull();
  await click("lib.jar/lib/Library.java:3:5");
  expect(screen.getByText("// working source")).toBeTruthy();
  expect(state.model.getValue()).toContain("// unsaved");
  state.edit("class Caller { } // newly edited");
  expect(screen.queryByText("// working source")).toBeNull();
  expect(state.openLocation).not.toHaveBeenCalled();
});

it.for([
  ["stale", "定義をもう一度検索してください。"],
  ["limit", "クラスの内容が 1 MiB を超えています。"],
] as const)(
  "依存クラスの本文を表示できない理由を候補から確認できる (%s)",
  async ([kind, message]) => {
    const target = { id: "binary-class", label: "lib.jar/lib/Binary.class" };
    openEditor({
      session: "java-" + kind,
      path: "Caller.java",
      initialStatus: javaConnection,
      replies: {
        languageServerQuery: () => ({
          kind: "definition",
          targets: [],
          javaTargets: [target],
          excluded: false,
        }),
        languageServerJavaSource: () => ({ kind }),
      },
    });
    await click("言語サーバー");
    await click("定義を検索");
    await click(target.label);
    const preview = within(
      screen.getByRole("region", { name: "依存クラスの内容" }),
    );
    expect(preview.getByRole("alert").textContent).toBe(message);
    expect(preview.queryByRole("region", { name: "Java の本文" })).toBeNull();
  },
);

it("サーバーの機能に合わせて操作を有効にし、定義の要求には現在の本文と位置を送る", async () => {
  const result = deferred<LanguageResult>();
  const state = openEditor({
    session: "definitions",
    initialStatus: { ...connected, features: ["definition"] },
    replies: { languageServerQuery: () => result.promise },
  });
  await click("言語サーバー");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "補完を表示" })
      .disabled,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "実装関係を検索" })
      .disabled,
  ).toBe(true);
  expect(screen.getByText(/サーバーが未対応 · 参照を検索/)).toBeTruthy();
  await click("定義を検索");
  expect(screen.getByText("応答を待っています…")).toBeTruthy();
  expect(state.invoke).toHaveBeenCalledWith(
    "languageServerQuery",
    "definitions",
    connected.id,
    expect.objectContaining({ path: "main.go", text: source }),
    "definition",
    { line: 2, character: 9 },
    expect.any(String),
  );
  await act(() =>
    result.resolve({
      kind: "definition",
      targets: [
        { path: "main.go", range },
        { path: "shared.go", range, version: "shared-rev" },
      ],
      changed: true,
      excluded: true,
    }),
  );
  expect(
    screen.getByText(/検索中に移動先のファイルが変わりました/),
  ).toBeTruthy();
  expect(screen.getByText("一部の移動先を表示できません。")).toBeTruthy();
  await click("main.go:3:5");
  expect(state.editorPane.setPosition).toHaveBeenCalledWith({
    lineNumber: 3,
    column: 5,
  });

  const rejectedMove =
    "編集中のファイルを保存してから、もう一度検索してください。";
  state.openLocation.mockImplementationOnce(
    async (_location, _prepare, _signal, fail) => {
      fail?.(rejectedMove);
      return false;
    },
  );
  await click("shared.go:3:5");
  expect(screen.getByRole("alert").textContent).toBe(rejectedMove);
  expect(state.openLocation).toHaveBeenCalledWith(
    {
      session: "definitions",
      path: "shared.go",
      line: 3,
      column: 5,
      version: "shared-rev",
    },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  state.openLocation.mockRejectedValueOnce(Error("read error"));
  await click("shared.go:3:5");
  expect(screen.getByRole("alert").textContent).toContain(
    "ファイルを読み込めませんでした。",
  );
});

it("検索中に編集すると古い結果を表示せず、新しい版で検索をやり直せる", async () => {
  const previous = deferred<LanguageResult>();
  const query = vi
    .fn()
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({
      kind: "references",
      targets: [],
      excluded: false,
    });
  const state = openEditor({
    session: "edit-query",
    initialStatus: connected,
    replies: { languageServerQuery: query },
  });
  await click("言語サーバー");
  await click("参照を検索");
  state.edit("package newdemo\n");
  await click("参照を検索");
  expect(
    screen.getByText("作業ツリー内に移動先が見つかりませんでした。"),
  ).toBeTruthy();
  await act(() =>
    previous.resolve({
      kind: "references",
      targets: [{ path: "old.go", range }],
      excluded: false,
    }),
  );
  expect(screen.queryByRole("button", { name: /old\.go/ })).toBeNull();
  expect(
    screen.getByText("作業ツリー内に移動先が見つかりませんでした。"),
  ).toBeTruthy();
});

it("実装関係を新しい本文で検索し直し、候補とその保存版を移動に渡す", async () => {
  const previous = deferred<LanguageResult>();
  const nextText = source.replace("package demo", "package newdemo");
  const query = vi
    .fn()
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({
      kind: "implementation",
      targets: [
        { path: "implementation.go", range, version: "confirmed-revision" },
      ],
      excluded: true,
    });
  const state = openEditor({
    session: "implementations",
    initialStatus: { ...connected, features: ["implementation"] },
    replies: { languageServerQuery: query },
  });
  await click("言語サーバー");
  await click("実装関係を検索");
  expect(screen.getByText("応答を待っています…")).toBeTruthy();
  state.edit(nextText);
  await click("実装関係を検索");
  expect(query).toHaveBeenLastCalledWith(
    "implementations",
    connected.id,
    expect.objectContaining({ path: "main.go", text: nextText, version: 2 }),
    "implementation",
    { line: 2, character: 9 },
    expect.any(String),
  );
  await act(() =>
    previous.resolve({
      kind: "implementation",
      targets: [{ path: "old.go", range }],
      excluded: false,
    }),
  );
  expect(screen.queryByRole("button", { name: /old\.go/ })).toBeNull();
  expect(screen.getByText("一部の移動先を表示できません。")).toBeTruthy();
  await click("implementation.go:3:5");
  expect(state.openLocation).toHaveBeenCalledWith(
    {
      session: "implementations",
      path: "implementation.go",
      line: 3,
      column: 5,
      version: "confirmed-revision",
    },
    undefined,
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it("英語の操作名で実装関係を検索して候補を確認できる", async () => {
  localStorage.setItem("grove.locale", "en");
  vi.resetModules();
  try {
    const { useLanguageServer: useEnglishServer } =
      await import("./LanguageServer.tsx");
    openEditor({
      session: "implementations-en",
      useServer: useEnglishServer,
      initialStatus: { ...connected, features: ["implementation"] },
      replies: {
        languageServerQuery: () => ({
          kind: "implementation",
          targets: [{ path: "implementation.go", range }],
          excluded: false,
        }),
      },
    });
    await click("Language server");
    await click("Find implementations");
    expect(
      within(
        screen.getByRole("region", { name: "Find implementations" }),
      ).getByRole("button", { name: "implementation.go:3:5" }),
    ).toBeTruthy();
  } finally {
    localStorage.removeItem("grove.locale");
    vi.resetModules();
  }
});

it.each([
  [
    { kind: "hover", text: "Greeting sounds friendly." },
    "Greeting sounds friendly.",
  ],
  [{ kind: "hover" }, "この位置にドキュメントがありません。"],
  [{ kind: "unsupported" }, "サーバーはこの操作に対応していません。"],
] as const)("クイックドキュメントの %j を表示する", async (reply, message) => {
  openEditor({
    session: "quick-doc",
    initialStatus: connected,
    replies: { languageServerQuery: () => reply },
  });
  await click("言語サーバー");
  await click("クイックドキュメント");
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.queryByText("応答を待っています…")).toBeNull();
});

it("クイックドキュメントで古い版の応答を受け取ったら表示せず、開き直せる", async () => {
  const pending = deferred<LanguageResult>();
  const query = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ kind: "hover", text: "Current documentation" });
  const state = openEditor({
    session: "stale-quick-doc",
    initialStatus: connected,
    replies: { languageServerQuery: query },
  });
  await click("言語サーバー");
  await click("クイックドキュメント");
  expect(
    state.invoke.mock.calls.filter(
      ([method]) => method === "languageServerQuery",
    ),
  ).toEqual([
    [
      "languageServerQuery",
      "stale-quick-doc",
      "go-server",
      expect.objectContaining({ path: "main.go", text: source }),
      "hover",
      { line: 2, character: 9 },
      expect.any(String),
    ],
  ]);
  expect(screen.getByText("応答を待っています…")).toBeTruthy();

  await act(() => pending.resolve({ kind: "stale" }));
  expect(screen.queryByLabelText("クイックドキュメント")).toBeNull();
  expect(screen.queryByText("応答を待っています…")).toBeNull();
  await click("クイックドキュメント");
  expect(screen.getByText("Current documentation")).toBeTruthy();
});

it("通信の失敗時に応答待ちを終え、次の操作を受け付ける", async () => {
  const query = vi
    .fn()
    .mockRejectedValueOnce(Error("disconnected"))
    .mockResolvedValueOnce({ kind: "hover", text: "Greeting" });
  openEditor({
    session: "query-error",
    initialStatus: connected,
    replies: { languageServerQuery: query },
  });
  await click("言語サーバー");
  await click("クイックドキュメント");
  expect(screen.getByRole("alert").textContent).toBe(
    "言語サーバーから応答を取得できませんでした。",
  );
  await click("クイックドキュメント");
  expect(screen.getByText("Greeting")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("エディターから補完を開き、キャンセルした補完を受信しても候補を表示しない", async () => {
  const pending = deferred<LanguageResult>();
  const state = openEditor({
    session: "completion",
    initialStatus: connected,
    replies: { languageServerQuery: () => pending.promise },
  });
  await click("言語サーバー");
  await click("補完を表示");
  expect(state.editorPane.focus).toHaveBeenCalled();
  expect(state.completionAction).toHaveBeenCalled();
  const provider = monaco.completion.mock.calls[0][1];
  const cancellation = new AbortController();
  const signal: CancellationToken = {
    get isCancellationRequested() {
      return cancellation.signal.aborted;
    },
    onCancellationRequested(listener) {
      const notifyCancellation = () => listener();
      cancellation.signal.addEventListener("abort", notifyCancellation);
      return {
        dispose: () =>
          cancellation.signal.removeEventListener("abort", notifyCancellation),
      };
    },
  };
  const completion = provider.provideCompletionItems(
    state.model,
    { lineNumber: 3, column: 12 } as Position,
    { triggerKind: 0 },
    signal,
  );
  const request = state.invoke.mock.calls.find(
    ([name]) => name === "languageServerQuery",
  );
  expect(request).toEqual([
    "languageServerQuery",
    "completion",
    connected.id,
    expect.objectContaining<Partial<Snapshot>>({ text: source }),
    "completion",
    { line: 2, character: 11 },
    expect.any(String),
  ]);
  cancellation.abort();
  expect(state.invoke).toHaveBeenCalledWith(
    "languageServerCancelQuery",
    "completion",
    connected.id,
    request?.at(-1),
  );
  pending.resolve({
    kind: "completion",
    items: [{ label: "Greeting", text: "Greeting" }],
  });
  expect(await completion).toBeUndefined();
});

it("補完候補の置換範囲を反映し、範囲を持たない候補ではカーソルまでの単語を置き換える", async () => {
  const state = openEditor({
    session: "completion-ranges",
    initialStatus: connected,
    replies: {
      languageServerQuery: () => ({
        kind: "completion",
        items: [
          {
            label: "Report",
            detail: "Use full report",
            text: "Report{\n    active: true,\n}",
            range: {
              start: { line: 2, character: 4 },
              end: { line: 2, character: 11 },
            },
          },
          { label: "Result", text: "Result" },
          { label: "price", text: 'price="$1"', snippet: true },
        ],
      }),
    },
  });
  await click("言語サーバー");
  await click("補完を表示");
  const provider = monaco.completion.mock.calls[0][1];
  const signal = {
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose() {} }),
  };
  const position = { lineNumber: 3, column: 12 } as Position;
  expect(
    await provider.provideCompletionItems(
      state.model,
      position,
      { triggerKind: 0 },
      signal,
    ),
  ).toMatchObject({
    suggestions: [
      {
        label: "Report",
        detail: "Use full report",
        insertText: "Report{\n    active: true,\n}",
        range: {
          startLineNumber: 3,
          endLineNumber: 3,
          startColumn: 5,
          endColumn: 12,
        },
      },
      {
        label: "Result",
        insertText: "Result",
        range: {
          startLineNumber: 3,
          endLineNumber: 3,
          startColumn: 9,
          endColumn: 12,
        },
      },

      {
        label: "price",
        insertText: 'price="$1"',
        insertTextRules: 5,
      },
    ],
  });

  const otherFile = { ...state.model };
  expect(
    await provider.provideCompletionItems(
      otherFile,
      position,
      { triggerKind: 0 },
      signal,
    ),
  ).toBeUndefined();
  expect(
    state.invoke.mock.calls.filter(
      ([method]) => method === "languageServerQuery",
    ),
  ).toEqual([
    [
      "languageServerQuery",
      "completion-ranges",
      "go-server",
      expect.objectContaining({ path: "main.go", text: source }),
      "completion",
      { line: 2, character: 11 },
      expect.any(String),
    ],
  ]);
});

it("接続状態の再取得で起動中・接続済み・停止中を区別する", async () => {
  const statuses = vi
    .fn()
    .mockRejectedValueOnce(Error("IPC unavailable"))
    .mockResolvedValueOnce({ ...connected, state: "starting" })
    .mockResolvedValueOnce(connected)
    .mockResolvedValueOnce({ ...connected, state: "stopping" })
    .mockResolvedValueOnce(undefined);
  openEditor({
    session: "polling",
    replies: { languageServerStatus: statuses },
  });
  await click("言語サーバー");
  expect(screen.getByRole("alert").textContent).toBe(
    "接続状態を確認できません。",
  );
  await advance(500);
  expect(screen.getByText("言語サーバーを起動中…")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "定義を検索" })).toBeNull();
  await advance(500);
  expect(screen.getByText("接続済み")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "定義を検索" })
      .disabled,
  ).toBe(false);
  await advance(500);
  expect(screen.getByText("言語サーバーを停止中…")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "言語サーバーを停止",
    }).disabled,
  ).toBe(true);
  await advance(500);
  expect(screen.getByText("未接続")).toBeTruthy();
});

it.each(["接続済みと応答する", "失敗する"])(
  "停止前の状態問い合わせが停止後に%s場合は、検索操作を再表示しない",
  async (reply) => {
    const outdated = deferred<ConnectionStatus>();
    const status = vi
      .fn()
      .mockResolvedValueOnce(connected)
      .mockReturnValueOnce(
        outdated.promise.then((result) => {
          if (reply === "失敗する") throw Error("Old status request failed");
          return result;
        }),
      )
      .mockResolvedValue(undefined);
    const { invoke } = openEditor({
      session: "stop-stale-status",
      replies: { languageServerStatus: status },
    });
    await click("言語サーバー");
    expect(screen.getByText("接続済み")).toBeTruthy();
    await advance(500);
    expect(
      invoke.mock.calls.filter(([method]) => method === "languageServerStatus"),
    ).toEqual([
      ["languageServerStatus", "stop-stale-status"],
      ["languageServerStatus", "stop-stale-status"],
    ]);

    await click("言語サーバーを停止");
    expect(invoke).toHaveBeenCalledWith(
      "languageServerStop",
      "stop-stale-status",
      "go-server",
    );
    expect(screen.getByText("未接続")).toBeTruthy();
    await act(() => outdated.resolve(connected));
    expect(screen.getByText("未接続")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "定義を検索" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "言語サーバーを設定" }),
    ).toBeTruthy();
  },
);

it("ファイルを閉じると開いていた起動確認の許可を破棄する", async () => {
  const { invoke, view } = openEditor({ session: "unmount-approval" });
  await click("言語サーバー");
  await reviewLaunch();
  expect(
    screen.getByRole("dialog", { name: "言語サーバーの起動を確認" }),
  ).toBeTruthy();
  view.unmount();
  expect(invoke).toHaveBeenCalledWith(
    "languageServerCancelPrepare",
    "unmount-approval",
    preview.token,
  );
});

it("同期を待つ間の連続編集を最後の本文にまとめる", async () => {
  const firstSync = deferred<string>();
  const sync = vi
    .fn()
    .mockReturnValueOnce(firstSync.promise)
    .mockResolvedValue("synced");
  const state = openEditor({
    session: "queued-sync",
    initialStatus: connected,
    replies: { languageServerSync: sync },
  });
  await click("言語サーバー");
  await advance(0);
  expect(sync).toHaveBeenCalledTimes(1);
  state.edit("package previous\n");
  await advance(180);
  state.edit("package current\n");
  await advance(180);
  expect(sync).toHaveBeenCalledTimes(1);
  await act(() => firstSync.resolve("synced"));
  expect(sync).toHaveBeenCalledTimes(2);
  expect(sync).toHaveBeenLastCalledWith(
    "queued-sync",
    connected.id,
    expect.objectContaining({ text: "package current\n", version: 3 }),
  );
});

it.each(["failed", "IPC unavailable"])(
  "同期が %s で失敗したファイルでは操作を止め、次に同期できると再開する",
  async (failure) => {
    const sync = vi.fn().mockResolvedValue("synced");
    if (failure === "failed") sync.mockResolvedValueOnce("failed");
    else sync.mockRejectedValueOnce(Error(failure));
    const state = openEditor({
      session: "sync-failure",
      initialStatus: connected,
      replies: { languageServerSync: sync },
    });
    await click("言語サーバー");
    await advance(0);
    expect(screen.getByRole("alert").textContent).toContain(
      "このファイルを同期できません。",
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "定義を検索" })
        .disabled,
    ).toBe(true);
    state.edit("package recovered\n");
    await advance(180);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "定義を検索" })
        .disabled,
    ).toBe(false);
  },
);

it("停止できたか確認できない場合は接続を残し、停止を再試行できる", async () => {
  const stop = vi
    .fn()
    .mockRejectedValueOnce(Error("IPC unavailable"))
    .mockResolvedValueOnce(true);
  openEditor({
    session: "stop-failure",
    initialStatus: connected,
    replies: { languageServerStop: stop },
  });
  await click("言語サーバー");
  await click("言語サーバーを停止");
  expect(screen.getByRole("alert").textContent).toBe(
    "言語サーバーの停止を確認できませんでした。",
  );
  expect(screen.getByText("接続済み")).toBeTruthy();
  await advance(500);
  expect(screen.getByRole("alert").textContent).toBe(
    "言語サーバーの停止を確認できませんでした。",
  );
  await click("言語サーバーを停止");
  expect(screen.getByText("未接続")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("編集中の版を送れなかった診断を消し、次の取得で現在の診断を表示する", async () => {
  const diagnostics = vi
    .fn()
    .mockResolvedValueOnce({
      revision: 1,
      state: {
        kind: "results",
        total: 1,
        issues: [{ range, severity: 1, message: "First problem" }],
      },
    })
    .mockRejectedValueOnce(Error("Connection interrupted"))
    .mockResolvedValueOnce({
      revision: 2,
      state: {
        kind: "results",
        total: 1,
        issues: [{ range, severity: 2, message: "Current problem" }],
      },
    });
  const state = openEditor({
    session: "diagnostics-retry",
    initialStatus: connected,
    replies: { languageServerDiagnostics: diagnostics },
  });
  await click("言語サーバー");
  expect(
    screen.getByRole("button", { name: "3:5 First problem" }),
  ).toBeTruthy();
  await advance(500);
  expect(screen.getByText("現在の本文の診断を待っています。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /First problem/ })).toBeNull();
  expect(monaco.markers).toHaveBeenLastCalledWith(
    state.model,
    expect.any(String),
    [],
  );
  await advance(500);
  expect(
    screen.getByRole("button", { name: "3:5 Current problem" }),
  ).toBeTruthy();
});

it("IME の変換中はサーバーに問い合わせず、確定した本文から検索できる", async () => {
  const state = openEditor({
    session: "composition",
    initialStatus: connected,
    replies: {
      languageServerQuery: () => ({ kind: "hover", text: "Greeting" }),
    },
  });
  await click("言語サーバー");
  state.editorPane.inComposition = true;
  await click("クイックドキュメント");
  const hover = monaco.hover.mock.calls[0][1];
  const position = { lineNumber: 3, column: 12 } as Position;
  const signal = {
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose() {} }),
  };
  expect(
    await hover.provideHover(state.model, position, signal),
  ).toBeUndefined();
  expect(
    state.invoke.mock.calls.some(([name]) => name === "languageServerQuery"),
  ).toBe(false);
  state.editorPane.inComposition = false;
  expect(await hover.provideHover(state.model, position, signal)).toEqual({
    contents: [{ value: "Greeting", isTrusted: false, supportHtml: false }],
  });
  await click("クイックドキュメント");
  expect(screen.getByText("Greeting")).toBeTruthy();
});

it("同期前に本文が上限を超えた時点で検索と補完を止める", async () => {
  const state = openEditor({
    session: "oversized-query",
    initialStatus: connected,
  });
  await click("言語サーバー");
  await advance(0);
  state.edit("あ".repeat(350_000));
  const provider = monaco.completion.mock.calls[0][1];
  const completion = await provider.provideCompletionItems(
    state.model,
    { lineNumber: 1, column: 2 } as Position,
    { triggerKind: 0 },
    {
      isCancellationRequested: false,
      onCancellationRequested: () => ({ dispose() {} }),
    },
  );
  expect(completion).toBeUndefined();
  await click("定義を検索");
  expect(screen.getByRole("alert").textContent).toContain("1 MiB 以下の UTF-8");
  expect(
    state.invoke.mock.calls.some(([name]) => name === "languageServerQuery"),
  ).toBe(false);
});

it("Vue の起動前に両方のサーバーとプラグインの検索先を表示する", async () => {
  const vue: LanguageServerConfig = {
    executable: "/test/bin/vue-language-server",
    args: ["--stdio"],
    language: "vue",
    suffix: ".vue",
    vueTypeScript: {
      executable: "/test/bin/typescript-language-server",
      args: ["--stdio"],
      pluginLocation: "/test/node_modules/@vue/language-server",
      tsserver: "/test/node_modules/typescript/lib/tsserver.js",
    },
  };
  const { invoke } = openEditor({
    session: "vue-approval",
    path: "Page.vue",
    replies: {
      languageServerPrepare: () => ({ ...preview, config: vue }),
      languageServerStart: () => ({
        ...connected,
        config: vue,
        state: "failed",
        reason: "vueTypeScriptRequired",
      }),
    },
  });
  await click("言語サーバー");
  await click("言語サーバーを設定");
  const fields = within(
    screen.getByRole("dialog", { name: "言語サーバーを設定" }),
  );
  const fill = (name: string, value: string) =>
    fireEvent.change(fields.getByRole("textbox", { name }), {
      target: { value },
    });
  fill("実行ファイルの絶対パス", vue.executable);
  fill("引数（JSON 文字列の配列）", JSON.stringify(vue.args));
  fill("TypeScript サーバーの絶対パス", vue.vueTypeScript!.executable);
  fill("tsserver.js の絶対パス", vue.vueTypeScript!.tsserver);
  fill(
    "Vue TypeScript プラグインの検索先（絶対パス）",
    vue.vueTypeScript!.pluginLocation,
  );
  fill("TypeScript サーバーの引数（JSON 文字列の配列）", '["--stdio"]');
  await click("実行内容を確認", fields);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerPrepare",
    "vue-approval",
    vue,
  );
  const confirmation = within(
    screen.getByRole("dialog", { name: "言語サーバーの起動を確認" }),
  );
  expect(confirmation.getByText(vue.executable)).toBeTruthy();
  expect(confirmation.getByText(vue.vueTypeScript!.executable)).toBeTruthy();
  expect(confirmation.getByText(vue.vueTypeScript!.tsserver)).toBeTruthy();
  expect(
    confirmation.getByText(vue.vueTypeScript!.pluginLocation),
  ).toBeTruthy();
  expect(invoke).not.toHaveBeenCalledWith(
    "languageServerStart",
    "vue-approval",
    preview.token,
  );
  await click("標準入出力で起動", confirmation);
  expect(invoke).toHaveBeenCalledWith(
    "languageServerStart",
    "vue-approval",
    preview.token,
  );
  expect(
    screen.getByText(
      "Vue Language Server 3 には TypeScript の連携設定が必要です。",
    ),
  ).toBeTruthy();
});

it("Vue と Angular を切り替えても設定や引数を混ぜずに確認する", async () => {
  const vue = {
    executable: "/test/bin/vue-language-server",
    args: ["--stdio"],
    language: "vue",
    suffix: ".vue",
    vueTypeScript: {
      executable: "/test/bin/typescript-language-server",
      args: ["--stdio"],
      pluginLocation: "/test/node_modules/@vue/language-server",
      tsserver: "/test/node_modules/typescript/lib/tsserver.js",
    },
  };
  const angular = {
    executable: "/test/bin/ngserver",
    args: ["--stdio", "--tsProbeLocations", "/test/client/node_modules"],
    language: "typescript",
    suffix: ".ts",
    angularProject: "client",
  };
  const prepare = vi.fn();
  render(
    <ConfigureLanguageServer
      defaults={vue}
      busy={false}
      error=""
      close={() => {}}
      prepare={prepare}
      connect={() => {}}
    />,
  );
  const form = within(
    screen.getByRole("dialog", { name: "言語サーバーを設定" }),
  );
  const angularMode = form.getByRole("checkbox", {
    name: "Angular Language Service",
  });
  const vueArguments = "TypeScript サーバーの引数（JSON 文字列の配列）";
  const vueExecutable = "TypeScript サーバーの絶対パス";
  const angularFolder = "Angular プロジェクトの相対パス";
  const fill = (name: string, value: string) =>
    fireEvent.change(form.getByRole("textbox", { name }), {
      target: { value },
    });
  await click("実行内容を確認", form);
  expect(prepare).toHaveBeenNthCalledWith(1, vue);

  fill(vueArguments, "invalid JSON");
  fireEvent.click(angularMode);
  expect(form.queryByRole("textbox", { name: vueArguments })).toBeNull();

  expect(form.queryByRole("textbox", { name: "LSP 言語 ID" })).toBeNull();
  expect(
    form.getByRole("textbox", { name: "実行ファイルの絶対パス" }),
  ).toHaveProperty("value", "");
  expect(
    form.getByRole("textbox", { name: "引数（JSON 文字列の配列）" }),
  ).toHaveProperty("value", "[]");
  fill("実行ファイルの絶対パス", angular.executable);
  fill("引数（JSON 文字列の配列）", JSON.stringify(angular.args));
  fill(angularFolder, angular.angularProject);
  await click("実行内容を確認", form);
  expect(prepare).toHaveBeenNthCalledWith(2, angular);

  fireEvent.click(angularMode);
  expect(form.queryByRole("textbox", { name: angularFolder })).toBeNull();
  expect(form.getByRole("textbox", { name: vueExecutable })).toHaveProperty(
    "value",
    vue.vueTypeScript.executable,
  );
  expect(form.getByRole("textbox", { name: vueArguments })).toHaveProperty(
    "value",
    "invalid JSON",
  );
  expect(
    form.getByRole("textbox", { name: "実行ファイルの絶対パス" }),
  ).toHaveProperty("value", vue.executable);
  expect(
    form.getByRole("textbox", { name: "引数（JSON 文字列の配列）" }),
  ).toHaveProperty("value", JSON.stringify(vue.args));
  fill(vueArguments, JSON.stringify(vue.vueTypeScript.args));
  await click("実行内容を確認", form);
  expect(prepare).toHaveBeenNthCalledWith(3, vue);

  fireEvent.click(angularMode);
  expect(
    form.getByRole("textbox", { name: "実行ファイルの絶対パス" }),
  ).toHaveProperty("value", angular.executable);
  expect(
    form.getByRole("textbox", { name: "引数（JSON 文字列の配列）" }),
  ).toHaveProperty("value", JSON.stringify(angular.args));
  expect(form.getByRole("textbox", { name: angularFolder })).toHaveProperty(
    "value",
    angular.angularProject,
  );
  await click("実行内容を確認", form);
  expect(prepare).toHaveBeenNthCalledWith(4, angular);
});

it("Vue の起動確認に失敗したとき TypeScript 本体とプラグインの入力欄を案内する", async () => {
  const { invoke } = openEditor({
    session: "vue-invalid-plugin",
    path: "Page.vue",
    replies: {
      languageServerPrepare: () => Promise.reject(new Error("Invalid plugin")),
    },
  });
  await click("言語サーバー");
  await click("言語サーバーを設定");
  const form = within(
    screen.getByRole("dialog", { name: "言語サーバーを設定" }),
  );
  for (const [name, value] of [
    ["実行ファイルの絶対パス", "/test/bin/vue-language-server"],
    ["TypeScript サーバーの絶対パス", "/test/bin/typescript-language-server"],
    ["tsserver.js の絶対パス", "/test/typescript/lib/tsserver.js"],
    ["Vue TypeScript プラグインの検索先（絶対パス）", "/test/invalid"],
  ]) {
    fireEvent.change(form.getByRole("textbox", { name }), {
      target: { value },
    });
  }
  await click("実行内容を確認", form);
  const message = form.getByRole("alert").textContent;
  expect(message).toContain("tsserver.js の絶対パス");
  expect(message).toContain("Vue TypeScript プラグインの検索先");
  expect(
    invoke.mock.calls.some(([method]) => method === "languageServerStart"),
  ).toBe(false);
});
