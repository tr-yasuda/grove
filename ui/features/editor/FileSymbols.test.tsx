// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { editor, Position } from "monaco-editor/editor/editor.api.js";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { useFileSymbols } from "./FileSymbols.tsx";
import { findSymbols, type SymbolResults } from "./symbols.ts";

vi.mock("./symbols.ts", async () => ({
  ...(await import("./symbolSourcePath.ts")),
  findSymbols: vi.fn(),
}));

const path = "app/main.ts";
const external = "app/title.ts";
const configs = [{ path: "app/tsconfig.json", version: "config-v1" }];
const match = {
  path: external,
  line: 2,
  column: 14,
  fileVersion: "file-v1",
  excerpt: { before: "export const ", match: "title", after: " = 1;" },
  previousLine: "// Previous line",
  nextLine: "// Following line",
};
const found: SymbolResults = {
  directory: undefined,
  configPath: "app/tsconfig.json",
  configVersions: configs,
  missingSources: [],
  total: 1,
  unreadable: 0,
  caseConflicts: 0,
  matches: [match],
};
const invoke = vi.fn();
const search = vi.mocked(findSymbols);
const disposeModels = new Set<() => void>();

beforeEach(() => {
  vi.stubGlobal("grove", { invoke });
  invoke.mockResolvedValue(true);
  search.mockResolvedValue(found);
  HTMLElement.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  for (const stop of disposeModels) stop();
  disposeModels.clear();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function openEditor({
  text = "title();\n",
  position = new Position(1, 3),
  file = path,
  readOnly = false,
  open = vi.fn<OpenEditorLocation>().mockResolvedValue(true),
}: {
  text?: string;
  position?: Position;
  file?: string;
  readOnly?: boolean;
  open?: ReturnType<typeof vi.fn<OpenEditorLocation>>;
} = {}) {
  const model = editor.createModel(text, "plaintext");
  disposeModels.add(() => model.dispose());
  const pane = {
    getModel: () => model,
    getPosition: () => position,
    getOption: () => readOnly,
    focus: vi.fn(),
    setPosition: vi.fn(),
    revealPositionInCenterIfOutsideViewport: vi.fn(),
  };
  const editorRef = {
    current: pane as unknown as editor.IStandaloneCodeEditor,
  };
  function Symbols({ files }: { files: readonly string[] | undefined }) {
    const { toolbar, panel, clear } = useFileSymbols(
      "worktree-a",
      file,
      files,
      editorRef,
      open,
    );
    useEffect(() => {
      const edits = model.onDidChangeContent(clear);
      return () => edits.dispose();
    }, [clear]);
    return (
      <>
        {toolbar}
        {panel}
      </>
    );
  }
  const view = render(<Symbols files={[file, external]} />);
  return {
    open,
    pane,
    model,
    changeFiles: (files: readonly string[] | undefined) =>
      view.rerender(<Symbols files={files} />),
  };
}

function startLookup(kind: "定義" | "参照" = "定義") {
  fireEvent.click(screen.getByRole("button", { name: `${kind}を調べる` }));
}

function results() {
  return screen.getByRole("region", { name: "シンボルの検索結果" });
}

it("カーソル位置に名前がなければ、検索せずカーソルの置き方を案内する", () => {
  openEditor({ text: "\n" });
  startLookup();
  expect(
    within(results()).getByText("調べたい名前にカーソルを置いてください。"),
  ).toBeDefined();
  expect(search).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(results());
});

it("未保存の本文の定義を検索し、選んだ抜粋と版を移動先へ渡す", async () => {
  const { model, open } = openEditor();
  act(() => model.setValue("title() + 1;\n"));
  startLookup();
  const destination = await screen.findByRole("button", {
    name: "app/title.ts:2:14 の行へ移動",
  });
  expect(search).toHaveBeenCalledExactlyOnceWith({
    lookup: "definition",
    session: "worktree-a",
    path,
    files: [path, external],
    text: "title() + 1;\n",
    offset: 2,
    signal: expect.any(AbortSignal),
  });
  expect(within(results()).getByText("// Previous line")).toBeDefined();
  expect(
    within(results()).getByText("title", { selector: "mark" }),
  ).toBeDefined();
  expect(within(results()).getByText("// Following line")).toBeDefined();
  fireEvent.click(destination);
  expect(open).toHaveBeenCalledExactlyOnceWith(
    {
      session: "worktree-a",
      path: external,
      line: 2,
      column: 14,
      version: "file-v1",
      symbolConfigs: configs,
      symbolMissingSources: [],
    },
    match.excerpt,
    expect.any(AbortSignal),
    expect.any(Function),
  );
});

it("定義の応答より先に参照が見つかった場合、参照の一覧を古い定義で上書きしない", async () => {
  const oldSearch = deferred<SymbolResults>();
  search
    .mockReturnValueOnce(oldSearch.promise)
    .mockResolvedValueOnce({ ...found, matches: [], total: 0 });
  openEditor();
  startLookup("定義");
  expect(within(results()).getByText("検索中…")).toBeDefined();
  startLookup("参照");
  await screen.findByText("該当する箇所が見つかりませんでした。");
  await act(() => oldSearch.resolve(found));
  expect(search.mock.calls[0][0].signal.aborted).toBe(true);
  expect(
    within(results()).getByRole("heading", { name: "参照 title" }),
  ).toBeDefined();
  expect(
    within(results()).queryByRole("button", { name: /の行へ移動/ }),
  ).toBeNull();
});

it("入力中に前の検索が終わっても、その本文の位置を表示しない", async () => {
  const pending = deferred<SymbolResults>();
  search.mockReturnValueOnce(pending.promise);
  const { model } = openEditor();
  startLookup();
  expect(within(results()).getByText("検索中…")).toBeDefined();
  act(() => model.setValue("replacement();\n"));
  await act(() => pending.resolve(found));
  expect(search.mock.calls[0][0].signal.aborted).toBe(true);
  expect(
    screen.queryByRole("region", { name: "シンボルの検索結果" }),
  ).toBeNull();
  expect(model.getValue()).toBe("replacement();\n");
});

it("入力変換中の Escape は検索を残し、確定後の Escape で閉じて編集に戻る", async () => {
  const pending = deferred<SymbolResults>();
  search.mockReturnValueOnce(pending.promise);
  const { pane } = openEditor();
  startLookup();
  fireEvent.keyDown(results(), { key: "Escape", isComposing: true });
  expect(within(results()).getByText("検索中…")).toBeDefined();
  fireEvent.keyDown(results(), { key: "Escape" });
  expect(pane.focus).toHaveBeenCalledOnce();
  expect(search.mock.calls[0][0].signal.aborted).toBe(true);
  await act(() => pending.resolve(found));
  expect(
    screen.queryByRole("region", { name: "シンボルの検索結果" }),
  ).toBeNull();
});

it("対象プロジェクトが切り替わると、前のファイル一覧で検索した位置を表示しない", async () => {
  const pending = deferred<SymbolResults>();
  search.mockReturnValueOnce(pending.promise);
  const { changeFiles } = openEditor();
  startLookup();
  changeFiles([path, "app/other.ts"]);
  await act(() => pending.resolve(found));
  expect(search.mock.calls[0][0].signal.aborted).toBe(true);
  expect(
    screen.queryByRole("region", { name: "シンボルの検索結果" }),
  ).toBeNull();
});

it.each([
  {
    failure: new DOMException("deadline", "TimeoutError"),
    message: "検索が時間切れになりました。",
  },
  { failure: Error("設定を読み込めません"), message: "設定を読み込めません" },
  { failure: "unknown", message: "検索できませんでした。" },
])(
  "検索に失敗すると $message と表示し、次の検索を受け付ける",
  async ({ failure, message }) => {
    search.mockRejectedValueOnce(failure);
    openEditor();
    startLookup();
    expect(await screen.findByText(message)).toBeDefined();
    startLookup();
    expect(
      await screen.findByRole("button", { name: /の行へ移動/ }),
    ).toBeDefined();
    expect(screen.queryByText(message)).toBeNull();
  },
);

it("同じファイルの位置を選ぶと、設定照合の成功後にだけカーソルが移動する", async () => {
  search.mockResolvedValue({
    ...found,
    matches: [{ ...match, path, line: 1, column: 1, fileVersion: undefined }],
  });
  invoke
    .mockRejectedValueOnce(Error("IPC interrupted"))
    .mockResolvedValueOnce(true);
  const { pane, open } = openEditor();
  startLookup("参照");
  const destination = await screen.findByRole("button", {
    name: "app/main.ts:1:1 の行へ移動",
  });
  fireEvent.click(destination);
  const warning = await screen.findByRole("alert");
  expect(warning.textContent).toBe(
    "TypeScript の検索範囲を確認できませんでした。再検索してください。",
  );
  expect(pane.setPosition).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();

  await act(() => fireEvent.click(destination));
  expect(pane.setPosition).toHaveBeenCalledExactlyOnceWith({
    lineNumber: 1,
    column: 1,
  });
  expect(invoke).toHaveBeenCalledWith(
    "verifySymbolConfigs",
    "worktree-a",
    configs,
    [],
  );
  expect(
    screen.queryByRole("region", { name: "シンボルの検索結果" }),
  ).toBeNull();
  expect(pane.focus).toHaveBeenCalledOnce();
});

it("絞り込まれた結果の数と、読み込めないファイルがあることを伝える", async () => {
  search
    .mockResolvedValueOnce({
      ...found,
      total: 101,
      unreadable: 2,
      caseConflicts: 3,
    })
    .mockResolvedValueOnce({ ...found, matches: [], total: 0, unreadable: 2 });
  openEditor();
  startLookup("参照");
  await screen.findByText("101件中1件を表示");
  expect(
    within(results()).getByText("検索範囲 · app/tsconfig.json"),
  ).toBeDefined();
  expect(
    within(results()).getByText(/読み込めなかった 2 ファイル/),
  ).toBeDefined();
  expect(
    within(results()).getByText(/大文字・小文字だけ異なる 3 ファイル/),
  ).toBeDefined();
  startLookup("定義");
  expect(
    await screen.findByText(
      "読み込めないファイルがあるため、結果を確定できません。",
    ),
  ).toBeDefined();
  expect(
    within(results()).queryByText("該当する箇所が見つかりませんでした。"),
  ).toBeNull();
});

it("移動先のファイルが検索後に変わった場合は、警告を示して検索結果と編集中の本文を残す", async () => {
  const stale =
    "ファイルが変更されたか、行が存在しません。再検索してください。";
  const open = vi
    .fn<OpenEditorLocation>()
    .mockImplementation(async (_location, _excerpt, _signal, reportFailure) => {
      reportFailure?.(stale);
      return false;
    });
  const { pane, model } = openEditor({ open });
  startLookup();
  const destination = await screen.findByRole("button", {
    name: "app/title.ts:2:14 の行へ移動",
  });
  fireEvent.click(destination);
  expect((await screen.findByRole("alert")).textContent).toBe(stale);
  expect(model.getValue()).toBe("title();\n");
  expect(pane.setPosition).not.toHaveBeenCalled();
  expect(
    within(results()).getByRole("button", {
      name: "app/title.ts:2:14 の行へ移動",
    }),
  ).toBeDefined();
});

it("移動先を選び直すと前の移動を取り消し、遅れて届いた警告を出さない", async () => {
  const late = deferred<void>();
  const open = vi
    .fn<OpenEditorLocation>()
    .mockImplementationOnce(
      async (_location, _excerpt, _signal, reportFailure) => {
        await late.promise;
        reportFailure?.("前の移動先の状態が変わりました。");
        return false;
      },
    )
    .mockResolvedValueOnce(true);
  search.mockResolvedValueOnce({
    ...found,
    total: 2,
    matches: [match, { ...match, line: 5 }],
  });
  openEditor({ open });
  startLookup("参照");
  fireEvent.click(
    await screen.findByRole("button", { name: "app/title.ts:2:14 の行へ移動" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "app/title.ts:5:14 の行へ移動" }),
  );
  await act(() => late.resolve());
  expect(open.mock.calls[0][2].aborted).toBe(true);
  expect(open.mock.calls[1][0]).toMatchObject({ path: external, line: 5 });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("下書きの確認中などで読み取り専用になっている間は、定義の検索を始めない", () => {
  openEditor({ readOnly: true });
  startLookup();
  expect(search).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("region", { name: "シンボルの検索結果" }),
  ).toBeNull();
});
