// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { JavaExternalization } from "./JavaExternalization.tsx";

const java = "src/main/java/Example.java";
const bundle = "src/main/resources/messages.properties";
const locale = "src/main/resources/messages_ja.properties";
const title = "文字列を翻訳へ移す";
const version = "a".repeat(64);
const selected = {
  isEmpty: () => false,
  startLineNumber: 2,
  startColumn: 1,
  endLineNumber: 2,
  endColumn: 5,
};
const ready = {
  status: "ready",
  key: "preview-id",
  inspected: [locale],
  files: [
    {
      path: bundle,
      changes: [{ line: 1, before: "", after: "hello=Hi", count: 1 }],
    },
    {
      path: java,
      changes: [
        {
          line: 2,
          before: '"Hi"',
          after: 'LANG.getString("hello").intern()',
          count: 1,
        },
      ],
    },
  ],
};
const drafts = vi.hoisted(() => new Set<string>());
vi.mock("../editor/drafts.ts", () => ({
  getDraft: async (key: string) => (drafts.has(key) ? { key } : undefined),
}));
vi.mock("../editor/textVersion.ts", () => ({
  textVersion: async () => "a".repeat(64),
}));

beforeEach(() => {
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
  drafts.clear();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function open(
  invoke: ReturnType<typeof vi.fn>,
  options: { dirty?: boolean; ranges?: (typeof selected)[] } = {},
) {
  vi.stubGlobal("grove", { invoke });
  const filesChanged = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <JavaExternalization
      session="session"
      path={java}
      saved={'class Example {\r\n"Hi"\n}'}
      dirty={options.dirty ?? false}
      pane={{
        current: {
          getSelections: () => options.ranges ?? [selected],
          getDomNode: () => undefined,
        } as unknown as editor.IStandaloneCodeEditor,
      }}
      workspace={{
        filesChanged,
        editedPath: () => undefined,
        worktree: "/worktree",
      }}
    />,
  );
  const button = screen.getByRole("button", { name: title });
  button.focus();
  fireEvent.click(button);
  const dialog = within(screen.getByRole("dialog", { name: title }));
  return {
    ...view,
    button,
    dialog,
    filesChanged,
    async preview(key = "hello") {
      fireEvent.change(
        dialog.getByRole("textbox", { name: "新しい翻訳キー" }),
        {
          target: { value: key },
        },
      );
      await act(async () => {
        fireEvent.click(dialog.getByRole("button", { name: "差分を確認" }));
      });
    },
  };
}

it("表示の選択位置を保存版の CRLF に合わせ、両差分を明示適用して再読込する", async () => {
  const invoke = vi.fn(async (method: string) =>
    method === "previewJavaExternalization"
      ? ready
      : {
          status: "recorded",
          result: {
            files: [
              { path: java, state: "applied" },
              { path: bundle, state: "applied" },
            ],
          },
        },
  );
  const { dialog, filesChanged, preview } = open(invoke);
  await preview();
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "previewJavaExternalization",
    "session",
    {
      path: java,
      version,
      start: 17,
      end: 21,
      key: "hello",
    },
    expect.any(String),
  );
  expect(dialog.getByText("hello=Hi")).toBeTruthy();
  expect(dialog.getByText('LANG.getString("hello").intern()')).toBeTruthy();
  await act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: "翻訳へ移す" }));
  });
  expect(invoke).toHaveBeenLastCalledWith(
    "applyJavaExternalization",
    "session",
    ready.key,
  );
  expect(filesChanged).toHaveBeenCalledExactlyOnceWith([bundle, java]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("Java が未保存の場合は差分を要求せず保存を案内する", () => {
  const invoke = vi.fn();
  const { dialog } = open(invoke, { dirty: true });
  expect(dialog.getByRole("alert").textContent).toBe(
    "Java ファイルを保存してください。",
  );
  expect(invoke).not.toHaveBeenCalled();
});

it("複数の文字列を選んだ場合は一つのリテラルを選ぶよう案内する", () => {
  const invoke = vi.fn();
  const { dialog } = open(invoke, { ranges: [selected, selected] });
  expect(dialog.getByRole("alert").textContent).toContain("一つ選んでください");
  expect(invoke).not.toHaveBeenCalled();
});

it("プレビュー後に翻訳の下書きが現れれば適用を送らず編集を保つ", async () => {
  const invoke = vi.fn().mockResolvedValue(ready);
  const { dialog, preview } = open(invoke);
  await preview();
  const draft = JSON.stringify(["session", bundle]);
  drafts.add(draft);
  await act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: "翻訳へ移す" }));
  });
  expect(dialog.getByRole("alert").textContent).toContain(bundle);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(drafts.has(draft)).toBe(true);
});

it("ロケールの下書きがあるときは差分を表示せず確認を破棄する", async () => {
  drafts.add(JSON.stringify(["session", locale]));
  const invoke = vi.fn().mockResolvedValue(ready);
  const { dialog, preview } = open(invoke);
  await preview();
  expect(dialog.getByRole("alert").textContent).toContain(locale);
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelTextReplacementPreview",
    "session",
    ready.key,
  );
  expect(dialog.queryByRole("button", { name: "翻訳へ移す" })).toBeNull();
});

it("差分の到着前に閉じた操作を破棄しボタンへフォーカスを戻す", async () => {
  const held = deferred<typeof ready>();
  const invoke = vi.fn((method: string) =>
    method === "previewJavaExternalization" ? held.promise : Promise.resolve(),
  );
  const { button, dialog, preview } = open(invoke);
  await preview();
  fireEvent.click(dialog.getAllByRole("button", { name: "閉じる" })[0]);
  await act(async () => held.resolve(ready));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelTextReplacementPreview",
    "session",
    ready.key,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("適用応答を確認できないときは連続適用を止め、復元記録を案内する", async () => {
  const invoke = vi.fn(async (method: string) => {
    if (method === "previewJavaExternalization") return ready;
    throw Error("IPC disconnected");
  });
  const { dialog, filesChanged, preview } = open(invoke);
  await preview();
  await act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: "翻訳へ移す" }));
  });
  expect(dialog.getByRole("alert").textContent).toContain("前回の置換結果");
  expect(dialog.queryByRole("button", { name: "差分を確認" })).toBeNull();
  expect(dialog.queryByRole("button", { name: "翻訳へ移す" })).toBeNull();
  fireEvent.click(dialog.getAllByRole("button", { name: "閉じる" })[1]);
  expect(filesChanged).toHaveBeenCalledExactlyOnceWith([bundle, java]);
});

it("既存キーを拒否されたら入力へ戻り、別のキーで差分を確認できる", async () => {
  const other = {
    ...ready,
    files: [
      {
        path: bundle,
        changes: [{ line: 1, before: "", after: "other=Hi", count: 1 }],
      },
      {
        path: java,
        changes: [
          {
            line: 2,
            before: '"Hi"',
            after: 'LANG.getString("other").intern()',
            count: 1,
          },
        ],
      },
    ],
  };
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ status: "duplicateKey" })
    .mockResolvedValueOnce(other)
    .mockResolvedValue(undefined);
  const { dialog, preview } = open(invoke);
  await preview();
  expect(dialog.getByRole("alert").textContent).toContain("別のキーを入力");
  expect(dialog.queryByText("hello=Hi")).toBeNull();
  await preview("other");
  expect(dialog.getByText("other=Hi")).toBeTruthy();
});

it("差分から戻ると古い確認を取り消して翻訳キーの入力に戻る", async () => {
  const invoke = vi.fn().mockResolvedValue(ready);
  const { dialog, preview } = open(invoke);
  await preview();
  fireEvent.click(dialog.getByRole("button", { name: "戻る" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelTextReplacementPreview",
    "session",
    ready.key,
  );
  expect(dialog.getByRole("textbox", { name: "新しい翻訳キー" })).toBe(
    document.activeElement,
  );
});

it.each([
  ["stale", "保存済みファイルが変わりました"],
  ["notStarted", "書き込む前に停止しました"],
])("適用が %s の場合は差分を破棄して案内する", async (status, message) => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ status });
  const { dialog, filesChanged, preview } = open(invoke);
  await preview();
  await act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: "翻訳へ移す" }));
  });
  expect(dialog.getByRole("alert").textContent).toContain(message);
  expect(dialog.queryByRole("button", { name: "翻訳へ移す" })).toBeNull();
  expect(filesChanged).not.toHaveBeenCalled();
});

it("中断の応答が失われても、閉じた後に届いた差分は表示しない", async () => {
  const held = deferred<typeof ready>();
  const invoke = vi.fn((method: string) =>
    method === "previewJavaExternalization"
      ? held.promise
      : Promise.reject(Error("IPC interrupted")),
  );
  const { button, dialog, preview } = open(invoke);
  await preview();
  fireEvent.click(dialog.getAllByRole("button", { name: "閉じる" })[0]);
  await act(async () => held.resolve(ready));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelTextReplacementPreview",
    "session",
    ready.key,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("適用応答の前に別のエディターへ切り替えても、古い操作で画面を更新しない", async () => {
  const held = deferred<{ status: "notStarted" }>();
  const invoke = vi.fn((method: string) =>
    method === "previewJavaExternalization"
      ? Promise.resolve(ready)
      : held.promise,
  );
  const { dialog, filesChanged, preview, unmount } = open(invoke);
  await preview();
  await act(async () => {
    fireEvent.click(dialog.getByRole("button", { name: "翻訳へ移す" }));
  });
  fireEvent.click(dialog.getAllByRole("button", { name: "閉じる" })[0]);
  expect(dialog.getByRole("status").textContent).toContain("確認しています");
  unmount();
  await act(async () => held.resolve({ status: "notStarted" }));
  expect(filesChanged).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("中断の結果が遅れて届いても閉じた画面を開き直さない", async () => {
  const held = deferred<{ status: "cancelled" }>();
  const invoke = vi.fn((method: string) =>
    method === "previewJavaExternalization" ? held.promise : Promise.resolve(),
  );
  const { button, dialog, preview } = open(invoke);
  await preview();
  fireEvent.click(dialog.getAllByRole("button", { name: "閉じる" })[0]);
  await act(async () => held.resolve({ status: "cancelled" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "cancelJavaExternalizationPreview",
    "session",
    expect.any(String),
  );
  expect(invoke).not.toHaveBeenCalledWith(
    "cancelTextReplacementPreview",
    "session",
    expect.anything(),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
});
