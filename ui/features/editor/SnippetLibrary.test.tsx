// @vitest-environment jsdom
import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { options } from "./monaco.ts";
import { FileSnippets } from "./FileSnippets.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import { profileSnippets } from "./snippetStorage.ts";

type TestRequest = { result?: unknown; onsuccess?: () => void };
type TestTransaction = {
  error: Error | null;
  onabort?: () => void;
  oncomplete?: () => void;
};

function snippetDatabase(initial?: unknown) {
  let saved = initial;
  let hasStore = initial !== undefined;
  let denied = false;
  let writeError: DOMException | undefined;
  let abortError: DOMException | undefined;
  let waitForOpen: Promise<void> | undefined;
  let waitForWrite: Promise<void> | undefined;
  const close = vi.fn();
  const createObjectStore = vi.fn(() => {
    hasStore = true;
  });
  const connection = {
    createObjectStore,
    close,
    transaction: vi.fn(() => {
      let cancelled = false;
      let pending = saved;
      const transaction: TestTransaction = { error: null };
      return Object.assign(transaction, {
        objectStore: () => ({
          get() {
            const request: TestRequest = { result: structuredClone(saved) };
            queueMicrotask(async () => {
              request.onsuccess?.();
              if (cancelled) return;
              const wait = waitForWrite;
              waitForWrite = undefined;
              await wait;
              if (abortError) {
                transaction.error = abortError;
                abortError = undefined;
                transaction.onabort?.();
                return;
              }
              saved = pending;
              transaction.oncomplete?.();
            });
            return request;
          },
          put(value: unknown) {
            if (writeError) {
              const error = writeError;
              writeError = undefined;
              throw error;
            }
            pending = structuredClone(value);
          },
        }),
        abort() {
          cancelled = true;
          queueMicrotask(() => transaction.onabort?.());
        },
      });
    }),
  };
  const open = vi.fn(() => {
    const request: {
      result: typeof connection;
      error: DOMException | null;
      onsuccess?: () => void;
      onerror?: () => void;
      onupgradeneeded?: () => void;
    } = { result: connection, error: null };
    queueMicrotask(async () => {
      await waitForOpen;
      if (denied) {
        request.error = new DOMException("Blocked", "SecurityError");
        request.onerror?.();
      } else {
        if (!hasStore) request.onupgradeneeded?.();
        request.onsuccess?.();
      }
    });
    return request;
  });
  vi.stubGlobal("indexedDB", { open });
  return {
    open,
    close,
    createObjectStore,
    setDenied(value: boolean) {
      denied = value;
    },
    throwOnPut() {
      writeError = new DOMException("Disk full", "QuotaExceededError");
    },
    failOnCommit() {
      abortError = new DOMException("Interrupted", "AbortError");
    },
    holdOpen(until: Promise<void>) {
      waitForOpen = until;
    },
    holdWrite(until: Promise<void>) {
      waitForWrite = until;
    },
  };
}

beforeEach(() => {
  stubMonacoEnvironment();
  const dialog = HTMLDialogElement.prototype;
  Object.defineProperties(dialog, {
    showModal: {
      value(this: HTMLDialogElement) {
        this.open = true;
      },
      configurable: true,
    },
    close: {
      value(this: HTMLDialogElement) {
        this.open = false;
      },
      configurable: true,
    },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function CodeEditor({
  text = "",
  path = "file:///first.txt",
}: {
  text?: string;
  path?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const pane = useRef<editor.IStandaloneCodeEditor>(null);
  useLayoutEffect(() => {
    if (!container.current) throw Error("エディターを配置できません");
    const model = editor.createModel(text, "plaintext");
    const active = editor.create(container.current, {
      ...options,
      model,
      quickSuggestions: false,
      dimension: { width: 640, height: 400 },
    });
    pane.current = active;
    return () => {
      active.dispose();
      model.dispose();
    };
  }, [text]);
  return (
    <section aria-label={path}>
      <div ref={container} />
      <FileSnippets editorRef={pane} />
    </section>
  );
}

function openManager(path = "file:///first.txt") {
  const code = within(screen.getByRole("region", { name: path }));
  fireEvent.click(code.getByRole("button", { name: "定型コード" }));
  return within(screen.getByRole("region", { name: "定型コード" }));
}

function fillDraft(name: string, body: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "短い名前" }), {
    target: { value: name },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "定型コードの本文" }), {
    target: { value: body },
  });
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

it("保存中は閉じられず、登録と削除が次の起動にも反映される", async () => {
  const storage = snippetDatabase();
  const releaseRead = deferred<void>();
  storage.holdOpen(releaseRead.promise);
  const view = render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  expect(dialog.getByText("読み込み中…")).toBeDefined();

  await act(async () => releaseRead.resolve());
  expect(dialog.getByText("定型コードはまだありません。")).toBeDefined();
  expect(storage.createObjectStore).toHaveBeenCalledWith("profile");
  expect(document.activeElement).toBe(button("新規登録"));
  fireEvent.click(button("新規登録"));
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "短い名前" }),
  );
  const releaseWrite = deferred<void>();
  storage.holdWrite(releaseWrite.promise);
  fillDraft("report", "console.log({{1:record}}){{0}}");
  fireEvent.click(button("登録する"));
  expect(button("保存中…").disabled).toBe(true);
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "閉じる" }).disabled,
  ).toBe(true);
  const unload = new Event("beforeunload", { cancelable: true });
  expect(window.dispatchEvent(unload)).toBe(false);
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(dialog.getByText("保存中…")).toBeDefined();
  await act(async () => releaseWrite.resolve());
  await dialog.findByRole("button", { name: "編集 · report" });
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(editor.getEditors()[0].hasTextFocus()).toBe(true));
  view.unmount();

  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const reopened = openManager();
  fireEvent.click(
    await reopened.findByRole("button", { name: "編集 · report" }),
  );
  expect(
    (
      screen.getByRole("textbox", {
        name: "定型コードの本文",
      }) as HTMLTextAreaElement
    ).value,
  ).toBe("console.log({{1:record}}){{0}}");
  fireEvent.click(button("削除"));
  expect(document.activeElement).toBe(button("キャンセル"));
  const name = reopened.getByRole<HTMLInputElement>("textbox", {
    name: "短い名前",
  });
  expect(name.readOnly).toBe(true);
  const openedTransactions = storage.open.mock.calls.length;
  name.focus();
  await userEvent.keyboard("{Enter}");
  expect(reopened.getByText("「report」の登録を削除しますか？")).toBeDefined();
  expect(storage.open).toHaveBeenCalledTimes(openedTransactions);
  fireEvent.click(button("キャンセル"));
  expect(button("変更を保存")).toBeDefined();
  fireEvent.click(button("削除"));
  fireEvent.click(button("削除する"));
  await reopened.findByText("定型コードはまだありません。");
  await expect(profileSnippets()).resolves.toEqual({ snippets: [] });
});

it("読込に失敗しても再試行でき、保存失敗では入力を維持する", async () => {
  const storage = snippetDatabase();
  storage.setDenied(true);
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  expect((await dialog.findByRole("alert")).textContent).toBe(
    "定型コードを読み込めませんでした。",
  );
  expect(document.activeElement).toBe(button("再試行"));
  storage.setDenied(false);
  fireEvent.click(button("再試行"));
  fireEvent.click(await dialog.findByRole("button", { name: "新規登録" }));
  fillDraft("report", "first report");
  storage.throwOnPut();
  fireEvent.click(button("登録する"));
  await dialog.findByText(/変更を保存できませんでした/);
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "短い名前" }).value,
  ).toBe("report");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "定型コードの本文",
    }).value,
  ).toBe("first report");
  await expect(profileSnippets()).resolves.toEqual({ snippets: [] });
  fireEvent.click(button("登録する"));
  await dialog.findByRole("button", { name: "編集 · report" });
  expect(storage.close).toHaveBeenCalledTimes(4);
});

it("名前と本文の境界を表示し、破棄を拒否したときは入力を残す", async () => {
  snippetDatabase();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  fireEvent.click(await dialog.findByRole("button", { name: "新規登録" }));
  for (const name of ["", "月次報告", "x".repeat(33)]) {
    fillDraft(name, "body");
    fireEvent.click(button("登録する"));
    expect(dialog.getByRole("alert").textContent).toMatch(
      /半角英数字と _ で1〜32文字/,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "短い名前" }),
    );
  }
  for (const body of ["", "📝".repeat(8_193)]) {
    fillDraft("a".repeat(32), body);
    fireEvent.click(button("登録する"));
    expect(dialog.getByRole("alert").textContent).toMatch(/1〜16384 UTF-16/);
  }
  fireEvent.click(button("キャンセル"));
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "定型コードの本文",
    }).value,
  ).toBe("📝".repeat(8_193));
  confirm.mockReturnValue(true);
  fireEvent.click(button("キャンセル"));
  expect(dialog.getByText("定型コードはまだありません。")).toBeDefined();
  fireEvent.click(button("新規登録"));
  fillDraft("a".repeat(32), "📝".repeat(8_192));
  fireEvent.click(button("登録する"));
  await dialog.findByRole("button", { name: "編集 · " + "a".repeat(32) });
});

it("別画面で変更された登録を上書きせず、同名も拒否して入力を残す", async () => {
  const original = { name: "report", body: "original" };
  const other = { name: "review", body: "other snippet" };
  snippetDatabase([original, other]);
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  fireEvent.click(await dialog.findByRole("button", { name: "編集 · report" }));
  fillDraft("review", "duplicate edits");
  fireEvent.click(button("変更を保存"));
  await dialog.findByText("この短い名前は登録済みです。");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "定型コードの本文",
    }).value,
  ).toBe("duplicate edits");
  const newer = { ...original, body: "saved elsewhere" };
  await act(async () => {
    await profileSnippets({ previous: original, next: newer });
  });
  fillDraft("report", "stale edits");
  fireEvent.click(button("変更を保存"));
  await dialog.findByText(/別の画面で変更されました/);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "定型コードの本文",
    }).value,
  ).toBe("stale edits");
  await expect(profileSnippets()).resolves.toEqual({
    snippets: [newer, other],
  });
  fireEvent.click(button("削除"));
  fireEvent.click(button("削除する"));
  await dialog.findByText(/別の画面で変更されました/);
  expect(button("削除する")).toBeDefined();
  await expect(profileSnippets()).resolves.toEqual({
    snippets: [newer, other],
  });
});

it("64件に達したライブラリでは新規登録を止め、既存の登録は更新できる", async () => {
  const snippets = Array.from({ length: 64 }, (_, i) => ({
    name: "item_" + String(i).padStart(2, "0"),
    body: "original",
  }));
  snippetDatabase(snippets);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  fireEvent.click(await dialog.findByRole("button", { name: "新規登録" }));
  fillDraft("overflow", "unsaved");
  fireEvent.click(button("登録する"));
  await dialog.findByText("定型コードは 64 件まで登録できます。");
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "定型コードの本文",
    }).value,
  ).toBe("unsaved");
  fireEvent.click(button("キャンセル"));
  fireEvent.click(button("編集 · item_63"));
  fillDraft("item_63", "updated");
  fireEvent.click(button("変更を保存"));
  await dialog.findByRole("button", { name: "編集 · item_63" });
  await expect(profileSnippets()).resolves.toEqual({
    snippets: [...snippets.slice(0, -1), { name: "item_63", body: "updated" }],
  });
});

it("外部の保存失敗、破損した登録、入力規則違反を成功として返さない", async () => {
  const valid = { name: "report", body: "valid" };
  const storage = snippetDatabase([valid]);
  await expect(
    profileSnippets({ next: { name: "illegal name", body: "invalid" } }),
  ).rejects.toThrow(errorWithMessage("Snippet transaction aborted"));
  storage.failOnCommit();
  await expect(profileSnippets({ previous: valid })).rejects.toThrow(
    errorWithMessage("Interrupted"),
  );
  await expect(profileSnippets()).resolves.toEqual({ snippets: [valid] });

  snippetDatabase([valid, { ...valid, body: "duplicate on disk" }]);
  await expect(profileSnippets()).rejects.toThrow(
    errorWithMessage("Snippet transaction aborted"),
  );
  await expect(profileSnippets({ previous: valid })).rejects.toThrow(
    errorWithMessage("Snippet transaction aborted"),
  );
});

it("定型コードの候補は編集中のモデルの空の単一選択にだけ出て、展開とUndoは通常の編集になる", async () => {
  snippetDatabase([
    { name: "wrap", body: "[{{1:label}}, {{2:value}}]{{0}}" },
    { name: "wrap_all", body: "all" },
    { name: "other", body: "other" },
  ]);
  render(
    <SnippetLibrary>
      <CodeEditor text={".wra\nwrap\nno_match"} />
      <CodeEditor path="file:///second.txt" text="wrap" />
    </SnippetLibrary>,
  );
  const dialog = openManager("file:///second.txt");
  await dialog.findByRole("button", { name: "編集 · wrap" });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  const [pane, other] = editor.getEditors();
  await waitFor(() => expect(other.hasTextFocus()).toBe(true));
  pane.focus();
  const action = pane.getAction("grove.file.snippetSuggestions");
  if (!action) throw Error("定型コードの候補を開けません");
  const triggerSuggestions = async () => {
    await act(async () => {
      await action.run();
    });
  };
  act(() => pane.setSelection(new Selection(1, 1, 1, 1)));
  await triggerSuggestions();
  expect(screen.queryByRole("option", { name: /wrap/ })).toBeNull();
  act(() => pane.setSelection(new Selection(1, 2, 1, 5)));
  await triggerSuggestions();
  expect(screen.queryByRole("option", { name: /wrap/ })).toBeNull();
  act(() =>
    pane.setSelections([new Selection(1, 5, 1, 5), new Selection(2, 5, 2, 5)]),
  );
  await triggerSuggestions();
  expect(screen.queryByRole("option", { name: /wrap/ })).toBeNull();
  act(() => pane.setPosition({ lineNumber: 3, column: 9 }));
  await triggerSuggestions();
  expect(screen.queryByRole("option", { name: /wrap/ })).toBeNull();
  expect(pane.getValue()).toBe(".wra\nwrap\nno_match");

  act(() => pane.setPosition({ lineNumber: 2, column: 5 }));
  const input = within(
    screen.getByRole("region", { name: "file:///first.txt" }),
  ).getByRole("textbox", { name: "Editor content" });
  fireEvent.compositionStart(input, { data: "入力中" });
  expect(pane.inComposition).toBe(true);
  await triggerSuggestions();
  expect(screen.queryByRole("option", { name: /wrap/ })).toBeNull();
  fireEvent.compositionEnd(input, { data: "" });
  await triggerSuggestions();
  await screen.findByRole("option", { name: /^wrap,/ });
  expect(screen.getByRole("option", { name: /wrap_all/ })).toBeDefined();
  expect(screen.queryByRole("option", { name: /other/ })).toBeNull();
  act(() => pane.trigger("keyboard", "acceptSelectedSuggestion", undefined));
  expect(pane.getValue()).toBe(".wra\n[label, value]\nno_match");
  expect(pane.getModel()?.getValueInRange(pane.getSelection()!)).toBe("label");
  act(() => pane.trigger("keyboard", "type", { text: "edited" }));
  await act(async () => pane.getModel()?.undo());
  expect(pane.getValue()).toBe(".wra\n[label, value]\nno_match");
  act(() =>
    pane.trigger("keyboard", "jumpToNextSnippetPlaceholder", undefined),
  );
  expect(pane.getModel()?.getValueInRange(pane.getSelection()!)).toBe("value");
  await act(async () => pane.getModel()?.undo());
  expect(pane.getValue()).toBe(".wra\nwrap\nno_match");
  expect(pane.getSelection()?.isEmpty()).toBe(true);
  expect(other.getValue()).toBe("wrap");
});

it("編集中にほかのエディターを閉じても、定型コードを閉じたら残ったファイルにフォーカスを戻す", async () => {
  snippetDatabase();
  function Editors({ first }: { first: boolean }) {
    return (
      <SnippetLibrary>
        {first && <CodeEditor key="first" />}
        <CodeEditor key="second" path="file:///second.txt" />
      </SnippetLibrary>
    );
  }
  const view = render(<Editors first />);
  const dialog = openManager("file:///second.txt");
  await dialog.findByRole("button", { name: "新規登録" });
  view.rerender(<Editors first={false} />);
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(editor.getEditors()[0].hasTextFocus()).toBe(true));
});

it.each(["成功", "失敗"])(
  "読込が終わる前に閉じた画面の%s通知を次の画面に出さない",
  async (result) => {
    const release = deferred<void>();
    const previous = snippetDatabase([{ name: "previous", body: "old" }]);
    previous.holdOpen(release.promise);
    previous.setDenied(result === "失敗");
    const closed = render(
      <SnippetLibrary>
        <CodeEditor />
      </SnippetLibrary>,
    );
    expect(openManager().getByText("読み込み中…")).toBeDefined();
    expect(previous.open).toHaveBeenCalledOnce();
    closed.unmount();

    snippetDatabase([{ name: "current", body: "new" }]);
    render(
      <SnippetLibrary>
        <CodeEditor />
      </SnippetLibrary>,
    );
    const reopened = openManager();
    await reopened.findByRole("button", { name: "編集 · current" });
    await act(async () => release.resolve());
    expect(
      reopened.getByRole("button", { name: "編集 · current" }),
    ).toBeDefined();
    expect(
      reopened.queryByRole("button", { name: "編集 · previous" }),
    ).toBeNull();
    expect(reopened.queryByRole("alert")).toBeNull();
  },
);
