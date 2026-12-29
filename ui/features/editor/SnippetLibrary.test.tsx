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
import {
  editor,
  languages,
  Selection,
} from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { options } from "./monaco.ts";
import { FileSnippets } from "./FileSnippets.tsx";
import { SnippetLibrary } from "./SnippetLibrary.tsx";
import {
  importProfileSnippets,
  profileSnippets,
  type Snippet,
} from "./snippetStorage.ts";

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
  language = "plaintext",
}: {
  text?: string;
  path?: string;
  language?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const pane = useRef<editor.IStandaloneCodeEditor>(null);
  useLayoutEffect(() => {
    if (!container.current) throw Error("エディターを配置できません");
    const model = editor.createModel(text, language);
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
  }, [text, language]);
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

it("選択した定型コードだけを Grove JSON v1 として持ち出せる", async () => {
  const body = 'if ({{1:test}}) {\n\treturn "$CLIPBOARD";\n}{{0}}';
  snippetDatabase([
    { name: "check", body },
    { name: "private", body: "this remains local" },
  ]);
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const manager = openManager();
  await manager.findByRole("button", { name: "編集 · check" });
  const share = manager.getByRole("button", { name: "共有する" });
  act(() => share.focus());
  fireEvent.click(share);
  const sharing = within(
    screen.getByRole("dialog", { name: "定型コードを共有" }),
  );
  const pick = await sharing.findByRole("checkbox", { name: "check" });
  expect(sharing.queryByRole("textbox", { name: "共有用 JSON" })).toBeNull();
  fireEvent.click(pick);
  const output = sharing.getByRole<HTMLTextAreaElement>("textbox", {
    name: "共有用 JSON",
  });
  expect(output.readOnly).toBe(true);
  act(() => output.focus());
  expect(output.selectionStart).toBe(0);
  expect(output.selectionEnd).toBe(output.value.length);
  expect(JSON.parse(output.value)).toEqual({
    format: "grove-snippets",
    version: 1,
    snippets: [{ name: "check", body }],
  });
  fireEvent.click(pick);
  expect(sharing.queryByRole("textbox", { name: "共有用 JSON" })).toBeNull();
  fireEvent.click(sharing.getByText("閉じる", { selector: "button" }));
  expect(screen.queryByRole("dialog", { name: "定型コードを共有" })).toBeNull();
  expect(document.activeElement).toBe(share);
});

it("共有画面を開くと、別画面で変更や削除された登録を読み直す", async () => {
  const edited = { name: "edited", body: "old body" };
  const deleted = { name: "deleted", body: "removed body" };
  const latest = { name: "edited", body: "new body" };
  snippetDatabase([deleted, edited]);
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const manager = openManager();
  await manager.findByRole("button", { name: "編集 · deleted" });
  await profileSnippets({ previous: edited, next: latest });
  await profileSnippets({ previous: deleted });
  fireEvent.click(manager.getByRole("button", { name: "共有する" }));
  const sharing = within(
    screen.getByRole("dialog", { name: "定型コードを共有" }),
  );
  fireEvent.click(await sharing.findByRole("checkbox", { name: "edited" }));
  expect(sharing.queryByRole("checkbox", { name: "deleted" })).toBeNull();
  const output = sharing.getByRole<HTMLTextAreaElement>("textbox", {
    name: "共有用 JSON",
  });
  expect(JSON.parse(output.value)).toEqual({
    format: "grove-snippets",
    version: 1,
    snippets: [latest],
  });
});

it("共有元の読み込みに失敗すると古い内容を表示せず、再試行できる", async () => {
  const entry = { name: "stale", body: "before deletion" };
  const storage = snippetDatabase([entry]);
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const manager = openManager();
  await manager.findByRole("button", { name: "編集 · stale" });
  await profileSnippets({ previous: entry });
  storage.setDenied(true);
  fireEvent.click(manager.getByRole("button", { name: "共有する" }));
  const sharing = within(
    screen.getByRole("dialog", { name: "定型コードを共有" }),
  );
  expect((await sharing.findByRole("alert")).textContent).toMatch(
    /読み込めませんでした/,
  );
  expect(sharing.queryByRole("checkbox")).toBeNull();
  storage.setDenied(false);
  fireEvent.click(sharing.getByRole("button", { name: "再試行" }));
  await sharing.findByText("定型コードはまだありません。");
  expect(sharing.queryByRole("alert")).toBeNull();
  expect(sharing.queryByRole("textbox", { name: "共有用 JSON" })).toBeNull();
});

function sharedJson(snippets: Snippet[]) {
  return JSON.stringify({ format: "grove-snippets", version: 1, snippets });
}

async function openImport() {
  render(
    <SnippetLibrary>
      <CodeEditor />
    </SnippetLibrary>,
  );
  const manager = openManager();
  fireEvent.click(await manager.findByRole("button", { name: "取り込む" }));
  const dialog = screen.getByRole("dialog", { name: "定型コードを取り込む" });
  const modal = within(dialog);
  const input = modal.getByRole<HTMLTextAreaElement>("textbox", {
    name: "共有用 JSON",
  });
  const review = modal.getByRole("button", { name: "内容を確認" });
  return { manager, dialog, modal, input, review };
}

it("貼り付けた新規項目を確認して取り込み、同名同文は重複させない", async () => {
  const existing = { name: "same", body: "already here" };
  const received = {
    name: "fresh",
    body: "{{1:new}}\t$TM_SELECTED_TEXT${USER}$CLIPBOARD{{0}}",
  };
  snippetDatabase([existing]);
  const { manager, modal, input, review } = await openImport();
  fireEvent.change(input, {
    target: { value: sharedJson([existing, received]) },
  });
  fireEvent.click(review);
  const apply = await modal.findByRole("button", { name: "取り込みを実行" });
  expect(await profileSnippets()).toEqual({ snippets: [existing] });
  expect(modal.getByText("登録済み（同じ本文）")).toBeDefined();
  fireEvent.click(apply);
  await modal.findByText("1 件を取り込みました。");
  expect(document.activeElement).toBe(input);
  expect(await profileSnippets()).toEqual({ snippets: [received, existing] });
  expect(manager.getByRole("button", { name: "編集 · fresh" })).toBeDefined();
});

it("同名異文の新旧を確認し、明示して選んだ項目だけを上書きする", async () => {
  const old = [
    { name: "keep", body: "keep this original" },
    { name: "replace", body: "previous body" },
  ];
  const received = [
    { name: "keep", body: "never replace this" },
    { name: "replace", body: "replacement body" },
  ];
  snippetDatabase(old);
  const { modal, input, review } = await openImport();
  fireEvent.change(input, { target: { value: sharedJson(received) } });
  fireEvent.click(review);
  const replace = await modal.findByRole<HTMLInputElement>("checkbox", {
    name: "replace を上書き",
  });
  const keep = modal.getByRole<HTMLInputElement>("checkbox", {
    name: "keep を上書き",
  });
  const apply = modal.getByRole<HTMLButtonElement>("button", {
    name: "取り込みを実行",
  });
  expect(replace.checked).toBe(false);
  expect(keep.checked).toBe(false);
  expect(apply.disabled).toBe(true);
  expect(modal.getByText("previous body")).toBeDefined();
  expect(modal.getByText("replacement body")).toBeDefined();
  fireEvent.click(replace);
  fireEvent.click(apply);
  await modal.findByText("1 件を取り込みました。");
  expect(await profileSnippets()).toEqual({ snippets: [old[0], received[1]] });
});

it("上書きの選択を解除して取り込むと、既存の本文を保って新規項目を登録する", async () => {
  const existing = { name: "keep", body: "local revision" };
  const added = { name: "new_entry", body: "new snippet" };
  snippetDatabase([existing]);
  const { modal, input, review } = await openImport();
  fireEvent.change(input, {
    target: {
      value: sharedJson([{ ...existing, body: "incoming revision" }, added]),
    },
  });
  fireEvent.click(review);
  const overwrite = await modal.findByRole<HTMLInputElement>("checkbox", {
    name: "keep を上書き",
  });
  fireEvent.click(overwrite);
  expect(overwrite.checked).toBe(true);
  fireEvent.click(overwrite);
  expect(overwrite.checked).toBe(false);
  fireEvent.click(modal.getByRole("button", { name: "取り込みを実行" }));
  await modal.findByText("1 件を取り込みました。");
  expect(await profileSnippets()).toEqual({ snippets: [existing, added] });
});

it("別画面で本文が変わると全件を止め、再確認で変わった本文だけ上書きを選び直す", async () => {
  const retain = { name: "retain", body: "still current" };
  const previous = { name: "stale", body: "reviewed body" };
  const concurrent = { name: "stale", body: "saved in another window" };
  const text = sharedJson([
    { name: "fresh", body: "first addition" },
    { name: "retain", body: "independent replacement" },
    { name: "stale", body: "stale replacement" },
  ]);
  snippetDatabase([retain, previous]);
  const { modal, input, review } = await openImport();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(review);
  const first = await modal.findByRole<HTMLInputElement>("checkbox", {
    name: "retain を上書き",
  });
  const stale = modal.getByRole<HTMLInputElement>("checkbox", {
    name: "stale を上書き",
  });
  const apply = modal.getByRole<HTMLButtonElement>("button", {
    name: "取り込みを実行",
  });
  fireEvent.click(first);
  fireEvent.click(stale);
  await profileSnippets({ previous, next: concurrent });
  fireEvent.click(apply);
  expect((await modal.findByRole("alert")).textContent).toMatch(/別の画面/);
  expect(await profileSnippets()).toEqual({ snippets: [retain, concurrent] });
  expect(input.value).toBe(text);
  expect(first.checked).toBe(true);
  expect(stale.checked).toBe(true);
  expect(apply.disabled).toBe(true);
  fireEvent.click(review);
  await modal.findByText(concurrent.body);
  expect(first.checked).toBe(true);
  expect(stale.checked).toBe(false);
  expect(apply.disabled).toBe(false);
});

it("取り込み前に追加予定の名前が別画面で登録されると、一括保存を中止する", async () => {
  const concurrent = { name: "reserved", body: "registered at the same time" };
  snippetDatabase([concurrent]);
  const result = await importProfileSnippets([
    { received: { name: "fresh", body: "unrelated addition" } },
    { received: concurrent },
  ]);
  expect(result).toEqual({ snippets: [concurrent], conflict: "outdated" });
  expect(await profileSnippets()).toEqual({ snippets: [concurrent] });
});

it("取り込みの入力がある間は破棄を確認し、閉じる操作を取り消せる", async () => {
  snippetDatabase([]);
  const { dialog, input } = await openImport();
  fireEvent.change(input, { target: { value: "incomplete text" } });
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(input.value).toBe("incomplete text");
  expect(confirm).toHaveBeenCalledTimes(1);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(
    screen.queryByRole("dialog", { name: "定型コードを取り込む" }),
  ).toBeNull();
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
});

it("件数上限の超過やコミット失敗で全件を止め、貼り付けと上書きの選択を保つ", async () => {
  const saved = Array.from({ length: 63 }, (_, index) => ({
    name: `local_${String(index).padStart(2, "0")}`,
    body: `original ${index}`,
  }));
  const storage = snippetDatabase(saved);
  const incoming = [
    { name: "extra_a", body: "first addition" },
    { name: "extra_b", body: "second addition" },
    { name: "local_01", body: "selected replacement" },
  ];
  const text = sharedJson(incoming);
  const { dialog, modal, input, review } = await openImport();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.click(review);
  const overwrite = await modal.findByRole<HTMLInputElement>("checkbox", {
    name: "local_01 を上書き",
  });
  fireEvent.click(overwrite);
  const apply = modal.getByRole("button", { name: "取り込みを実行" });
  fireEvent.click(apply);
  expect((await modal.findByRole("alert")).textContent).toMatch(/64 件まで/);
  expect(await profileSnippets()).toEqual({ snippets: saved });
  expect(input.value).toBe(text);
  expect(overwrite.checked).toBe(true);
  await profileSnippets({ previous: saved[0] });
  storage.failOnCommit();
  fireEvent.click(apply);
  expect((await modal.findByRole("alert")).textContent).toMatch(
    /取り込めませんでした/,
  );
  expect(await profileSnippets()).toEqual({ snippets: saved.slice(1) });
  expect(input.value).toBe(text);
  expect(overwrite.checked).toBe(true);
  const commit = deferred<void>();
  storage.holdWrite(commit.promise);
  fireEvent.click(apply);
  const pending = await modal.findByRole<HTMLButtonElement>("button", {
    name: "取り込み中…",
  });
  expect(pending.disabled).toBe(true);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(input.value).toBe(text);
  expect(input.readOnly).toBe(true);
  await act(async () => commit.resolve());
  await modal.findByText("3 件を取り込みました。");
  expect(await profileSnippets()).toEqual({
    snippets: [...incoming, ...saved.slice(2)],
  });
});

it("取り込みの確認中に読み込めなくても JSON が残り、復旧後は確認し直せる", async () => {
  const storage = snippetDatabase([]);
  const { modal, input, review } = await openImport();
  fireEvent.change(input, { target: { value: "not JSON" } });
  fireEvent.click(review);
  expect((await modal.findByRole("alert")).textContent).toMatch(
    /形式、短い名前、本文/,
  );
  expect(input.value).toBe("not JSON");
  const text = sharedJson([{ name: "fresh", body: "body" }]);
  fireEvent.change(input, { target: { value: text } });
  storage.setDenied(true);
  fireEvent.click(review);
  expect((await modal.findByRole("alert")).textContent).toMatch(
    /読み込めませんでした/,
  );
  expect(input.value).toBe(text);
  storage.setDenied(false);
  fireEvent.click(review);
  expect(await modal.findByRole("heading", { name: "取り込む内容" })).toBe(
    document.activeElement,
  );
  expect(modal.queryByRole("alert")).toBeNull();
});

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

it("Groovy の空行から登録不要の反復を開いて展開できる", async () => {
  snippetDatabase();
  render(
    <SnippetLibrary>
      <CodeEditor text="    " language="groovy" />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  await dialog.findByRole("button", { name: "新規登録" });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  const [pane] = editor.getEditors();
  await waitFor(() => expect(pane.hasTextFocus()).toBe(true));
  act(() => pane.setPosition({ lineNumber: 1, column: 5 }));
  const action = pane.getAction("grove.file.snippetSuggestions");
  if (!action) throw Error("定型コードの候補を開けません");
  await act(async () => action.run());
  await screen.findByRole("option", { name: /each_item.*要素を順に処理/ });
  act(() => pane.trigger("keyboard", "toggleSuggestionDetails", undefined));
  await screen.findByText(/items\.each \{ item ->/);
  const input = screen.getByRole("textbox", { name: "Editor content" });
  fireEvent.compositionStart(input, { data: "入力中" });
  await waitFor(() =>
    expect(screen.queryByRole("option", { name: /each_item/ })).toBeNull(),
  );
  await act(async () => action.run());
  await expect(
    screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
  ).rejects.toThrow(/Unable to find role/);
  fireEvent.compositionEnd(input, { data: "" });
  await act(async () => action.run());
  await screen.findByRole("option", { name: /each_item.*要素を順に処理/ });
  act(() => pane.trigger("keyboard", "acceptSelectedSuggestion", undefined));
  expect(pane.getValue()).toBe("    items.each { item ->\n        \n    }");
  await act(async () => pane.getModel()?.undo());
  expect(pane.getValue()).toBe("    ");
});

it("同名の登録を読み込む前と失敗時は組み込み候補を保留し、再試行後は登録した本文を使う", async () => {
  const release = deferred<void>();
  const storage = snippetDatabase([
    { name: "each_item", body: "println 'registered'" },
  ]);
  storage.holdOpen(release.promise);
  storage.setDenied(true);
  render(
    <SnippetLibrary>
      <CodeEditor text="each_item" language="groovy" />
    </SnippetLibrary>,
  );
  const [pane] = editor.getEditors();
  const action = pane.getAction("grove.file.snippetSuggestions");
  if (!action) throw Error("定型コードの候補を開けません");
  const trigger = async () => {
    await act(async () => action.run());
  };
  pane.focus();
  act(() => pane.setPosition({ lineNumber: 1, column: 10 }));
  await trigger();
  await expect(
    screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
  ).rejects.toThrow(/Unable to find role/);

  const dialog = openManager();
  expect(dialog.getByText("読み込み中…")).toBeDefined();
  await act(async () => release.resolve());
  await dialog.findByText("定型コードを読み込めませんでした。");
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(pane.hasTextFocus()).toBe(true));
  await trigger();
  await expect(
    screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
  ).rejects.toThrow(/Unable to find role/);

  storage.setDenied(false);
  const retryDialog = openManager();
  fireEvent.click(retryDialog.getByRole("button", { name: "再試行" }));
  await retryDialog.findByRole("button", { name: "編集 · each_item" });
  fireEvent.click(retryDialog.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(pane.hasTextFocus()).toBe(true));
  await trigger();
  await screen.findByRole("option", { name: /^each_item,.*定型コード/ });
  expect(screen.queryByRole("option", { name: /要素を順に処理/ })).toBeNull();
  act(() => pane.trigger("keyboard", "acceptSelectedSuggestion", undefined));
  expect(pane.getValue()).toBe("println 'registered'");
});

it("Groovy の略名だけを照合し、単語やレシーバの途中で組み込み候補を出さない", async () => {
  snippetDatabase([{ name: "local", body: "registered" }]);
  render(
    <SnippetLibrary>
      <CodeEditor
        text={"items?.each_item\neach_items\neach_item;\nif_\nitems.local"}
        language="groovy"
      />
      <CodeEditor text="each_item" path="file:///second.txt" />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  await dialog.findByRole("button", { name: "編集 · local" });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  const [pane, other] = editor.getEditors();
  await waitFor(() => expect(other.hasTextFocus()).toBe(true));
  pane.focus();
  const action = pane.getAction("grove.file.snippetSuggestions");
  if (!action) throw Error("定型コードの候補を開けません");
  const openAt = async (lineNumber: number, column: number) => {
    act(() => pane.setPosition({ lineNumber, column }));
    await act(async () => action.run());
  };
  for (const [line, column] of [
    [1, 17],
    [2, 10],
    [3, 10],
  ]) {
    await openAt(line, column);
    await expect(
      screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
    ).rejects.toThrow(/Unable to find role/);
  }

  await openAt(4, 4);
  await screen.findByRole("option", { name: /if_null.*null の場合に処理/ });
  expect(
    screen.getByRole("option", { name: /if_not_null.*null でなければ処理/ }),
  ).toBeDefined();
  expect(
    screen.queryByRole("option", { name: /each_item|filter_items/ }),
  ).toBeNull();
  act(() => pane.trigger("keyboard", "hideSuggestWidget", undefined));
  await openAt(5, 12);
  await screen.findByRole("option", { name: /^local,.*定型コード/ });
  act(() => pane.trigger("keyboard", "hideSuggestWidget", undefined));
  act(() => {
    other.focus();
    other.setPosition({ lineNumber: 1, column: 10 });
  });
  await act(async () =>
    other.getAction("grove.file.snippetSuggestions")?.run(),
  );
  await expect(
    screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
  ).rejects.toThrow(/Unable to find role/);
});

it("Groovy の最新登録の読込中に本文を編集した場合や読込に失敗した場合は候補を出さない", async () => {
  const storage = snippetDatabase();
  render(
    <SnippetLibrary>
      <CodeEditor text="    " language="groovy" />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  await dialog.findByRole("button", { name: "新規登録" });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  const [pane] = editor.getEditors();
  await waitFor(() => expect(pane.hasTextFocus()).toBe(true));
  act(() => pane.setPosition({ lineNumber: 1, column: 5 }));
  const action = pane.getAction("grove.file.snippetSuggestions");
  if (!action) throw Error("定型コードの候補を開けません");

  const release = deferred<void>();
  storage.holdOpen(release.promise);
  const opening = action.run();
  await waitFor(() => expect(storage.open).toHaveBeenCalledTimes(2));
  act(() => pane.trigger("keyboard", "type", { text: "each" }));
  await act(async () => {
    release.resolve();
    await opening;
  });
  expect(pane.getValue()).toBe("    each");
  await expect(
    screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
  ).rejects.toThrow(/Unable to find role/);

  storage.setDenied(true);
  await act(async () => action.run());
  await expect(
    screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
  ).rejects.toThrow(/Unable to find role/);

  const failedDialog = openManager();
  await failedDialog.findByText("定型コードを読み込めませんでした。");
  storage.setDenied(false);
  fireEvent.click(failedDialog.getByRole("button", { name: "再試行" }));
  await failedDialog.findByRole("button", { name: "新規登録" });
  fireEvent.click(failedDialog.getByRole("button", { name: "閉じる" }));
  await waitFor(() => expect(pane.hasTextFocus()).toBe(true));
  await act(async () => pane.getModel()?.undo());
  expect(pane.getValue()).toBe("    ");
  act(() => pane.setPosition({ lineNumber: 1, column: 5 }));
  await act(async () => action.run());
  await screen.findByRole("option", { name: /each_item.*要素を順に処理/ });
});

it("別の補完が応答待ちでも、IME変換を始めた後に古い Groovy の候補を表示しない", async () => {
  snippetDatabase();
  render(
    <SnippetLibrary>
      <CodeEditor text="    " language="groovy" />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  await dialog.findByRole("button", { name: "新規登録" });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  const [pane] = editor.getEditors();
  await waitFor(() => expect(pane.hasTextFocus()).toBe(true));
  act(() => pane.setPosition({ lineNumber: 1, column: 5 }));

  const entered = deferred<void>();
  const release = deferred<void>();
  const competingProvider = languages.registerCompletionItemProvider(
    { language: "groovy", scheme: "inmemory" },
    {
      async provideCompletionItems() {
        entered.resolve();
        await release.promise;
        return { suggestions: [] };
      },
    },
  );
  try {
    const action = pane.getAction("grove.file.snippetSuggestions");
    if (!action) throw Error("定型コードの候補を開けません");
    await act(async () => action.run());
    await entered.promise;
    const input = screen.getByRole("textbox", { name: "Editor content" });
    fireEvent.compositionStart(input, { data: "入力中" });
    await act(async () => release.resolve());
    await expect(
      screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
    ).rejects.toThrow(/Unable to find role/);
    expect(pane.getValue()).toBe("    ");
  } finally {
    release.resolve();
    competingProvider.dispose();
  }
});

it("Groovy の組み込み候補は登録した定型コードと同じく略名の大文字と小文字を区別する", async () => {
  snippetDatabase();
  render(
    <SnippetLibrary>
      <CodeEditor text="EACH_ITEM" language="groovy" />
    </SnippetLibrary>,
  );
  const dialog = openManager();
  await dialog.findByRole("button", { name: "新規登録" });
  fireEvent.click(dialog.getByRole("button", { name: "閉じる" }));
  const [pane] = editor.getEditors();
  await waitFor(() => expect(pane.hasTextFocus()).toBe(true));
  act(() => pane.setPosition({ lineNumber: 1, column: 10 }));
  const action = pane.getAction("grove.file.snippetSuggestions");
  if (!action) throw Error("定型コードの候補を開けません");
  await act(async () => action.run());
  await expect(
    screen.findByRole("option", { name: /each_item/ }, { timeout: 500 }),
  ).rejects.toThrow(/Unable to find role/);
  expect(pane.getValue()).toBe("EACH_ITEM");
});
