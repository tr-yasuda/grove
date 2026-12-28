// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { usePreview } from "./usePreview.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function previewWorkspace(
  invoke: NonNullable<typeof window.grove>["invoke"],
  current: string,
) {
  vi.stubGlobal("grove", { on: () => () => {}, invoke });
  const opened = vi.fn();
  const report = vi.fn();
  const canReload = vi.fn(() => true);
  const options = {
    id: "session",
    base: "base",
    rev: "target",
    editing: true,
    current,
    onFileOpened: opened,
    canReload,
    reportError: report,
  };
  const workspace = renderHook(usePreview, { initialProps: options });
  return {
    ...workspace,
    opened,
    report,
    canReload,
    select: (current: string) => workspace.rerender({ ...options, current }),
  };
}

it.each([
  { kind: "unsafe", message: "WAL やジャーナルを使うデータベースです" },
  { kind: "changed", message: "読み込み中にファイルが変更されました" },
  {
    kind: "invalid",
    message: "SQLite のスナップショットを認識できませんでした",
  },
])(
  "開けないデータベースの理由を示し、再試行後は安全なコピーを表示する ($kind)",
  async ({ kind, message }) => {
    const bytes = new Uint8Array([4, 2]).buffer;
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ kind })
      .mockResolvedValueOnce({ kind: "sqlite", bytes });
    const { result, opened } = previewWorkspace(invoke, "ledger.sqlite3");
    await waitFor(() => expect(result.current.warning).toContain(message));
    expect(result.current.readingSnapshot).toBe(false);
    expect(result.current.preview).toBeUndefined();
    expect(opened).not.toHaveBeenCalled();
    await act(async () => result.current.retryPreview());
    expect(result.current.warning).toBe("");
    expect(result.current.preview?.sqlite).toBe(bytes);
    expect(result.current.readingSnapshot).toBe(false);
    expect(opened).not.toHaveBeenCalled();
    expect(invoke.mock.calls).toEqual([
      ["sqliteSnapshot", "session", "ledger.sqlite3"],
      ["sqliteSnapshot", "session", "ledger.sqlite3"],
    ]);
  },
);

it("別のデータベースへ移動したとき、前の応答は新しい読み込み表示と本文に影響しない", async () => {
  const first = deferred<{ kind: "unsafe" }>();
  const second = deferred<{ kind: "text"; text: string }>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const { result, select, opened } = previewWorkspace(invoke, "previous.db");
  expect(result.current.readingSnapshot).toBe(true);
  select("draft.sqlite");
  await act(async () => first.resolve({ kind: "unsafe" }));
  expect(result.current.readingSnapshot).toBe(true);
  expect(result.current.warning).toBe("");
  act(() => result.current.reloadPreview());
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(async () => second.resolve({ kind: "text", text: "SQL のメモ" }));
  expect(result.current.readingSnapshot).toBe(false);
  expect(result.current.preview?.after).toBe("SQL のメモ");
  expect(opened).toHaveBeenCalledExactlyOnceWith("draft.sqlite");
});

it("表示中のデータベースを更新しても同じ表示を保ち、後から通常のテキストに替わったら読み直す", async () => {
  const original = new Uint8Array([1]).buffer;
  const updated = new Uint8Array([2]).buffer;
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ kind: "sqlite", bytes: original })
    .mockResolvedValueOnce({ kind: "sqlite", bytes: updated })
    .mockResolvedValueOnce({ kind: "text", text: "replaced" });
  const { result } = previewWorkspace(invoke, "sample.db");
  await waitFor(() => expect(result.current.preview?.sqlite).toBe(original));
  const key = result.current.key;
  act(() =>
    result.current.setPreview({ key, sqlite: original, sqliteOpened: true }),
  );
  await act(async () => result.current.reloadPreview());
  expect(result.current.preview).toEqual({
    key,
    sqlite: updated,
    sqliteOpened: true,
  });
  await act(async () => result.current.reloadPreview());
  expect(result.current.key).not.toBe(key);
  expect(result.current.preview).toEqual({
    key: result.current.key,
    after: "replaced",
  });
});

it("デコードに失敗した画像だけを読み直し、Java クラスは専用の読み込みを使う", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce("data:image/png;base64,old")
    .mockResolvedValueOnce("data:image/png;base64,new")
    .mockResolvedValueOnce("class Example");
  const { result, select, opened } = previewWorkspace(invoke, "icon.PNG");
  await waitFor(() =>
    expect(result.current.preview?.after).toBe("data:image/png;base64,old"),
  );
  expect(opened).not.toHaveBeenCalled();
  act(() => result.current.setWarning("画像をデコードできません"));
  await act(async () => result.current.retryPreview());
  expect(result.current.preview?.after).toBe("data:image/png;base64,new");
  expect(result.current.warning).toBe("");
  act(() => result.current.setWarning("別ファイルへ移動する前の警告"));
  select("Example.CLASS");
  await waitFor(() =>
    expect(result.current.preview?.after).toBe("class Example"),
  );
  expect(result.current.warning).toBe("");
  expect(result.current.compiled).toBe(true);
  expect(result.current.isImage).toBe(false);
  expect(invoke.mock.calls).toEqual([
    ["image", "session", "icon.PNG"],
    ["image", "session", "icon.PNG"],
    ["bytecode", "session", "Example.CLASS"],
  ]);
});

it("ファイル選択前は読み込まず、ファイルが開けない場合は選択を保って再試行できる", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("Open failed"))
    .mockResolvedValueOnce("data:image/png;base64,recovered");
  const { result, select } = previewWorkspace(invoke, "");
  expect(invoke).not.toHaveBeenCalled();
  expect(result.current.preview).toBeUndefined();
  select("recovered.png");
  await waitFor(() => expect(result.current.warning).toContain("Open failed"));
  expect(result.current.preview).toBeUndefined();
  await act(async () => result.current.retryPreview());
  expect(result.current.warning).toBe("");
  expect(result.current.preview?.after).toBe("data:image/png;base64,recovered");
  expect(invoke.mock.calls).toEqual([
    ["image", "session", "recovered.png"],
    ["image", "session", "recovered.png"],
  ]);
});

it("改名元の指定がない比較では両方の版に同じファイルパスを使う", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValue({ before: "比較元", after: "比較先" });
  vi.stubGlobal("grove", { invoke });
  const { result } = renderHook(() =>
    usePreview({
      current: "src/main.ts",
      id: "session",
      base: "base-commit",
      rev: "target-commit",
      editing: false,
      canReload: () => true,
      onFileOpened: vi.fn(),
      reportError: vi.fn(),
    }),
  );
  await waitFor(() => expect(result.current.preview?.after).toBe("比較先"));
  expect(result.current.preview?.before).toBe("比較元");
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "diff",
    "session",
    "base-commit",
    "target-commit",
    "src/main.ts",
    "src/main.ts",
  );
});

it("フライトレコーディングは本文を読み出さず、更新で表示を作り直す", () => {
  const invoke = vi.fn();
  const { result, opened } = previewWorkspace(invoke, "flight.jfr");
  const before = result.current.key;
  expect(result.current.isJfr).toBe(true);
  act(() => result.current.reloadPreview());
  expect(result.current.isJfr).toBe(true);
  expect(result.current.key).not.toBe(before);
  expect(invoke).not.toHaveBeenCalled();
  expect(opened).not.toHaveBeenCalled();
});

it("再読み込み中に別ファイルへ進んだら、古い失敗を現在のエディターに表示しない", async () => {
  const failed = deferred<void>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce("first")
    .mockImplementationOnce(async () => {
      await failed.promise;
      throw new Error("Previous file was removed");
    })
    .mockResolvedValueOnce("second");
  const { result, select, report } = previewWorkspace(invoke, "first.txt");
  await waitFor(() => expect(result.current.preview?.after).toBe("first"));
  const reloading = result.current.reloadPreview();
  select("second.txt");
  await waitFor(() => expect(result.current.preview?.after).toBe("second"));
  await act(async () => {
    failed.resolve();
    await reloading;
  });
  expect(result.current.preview?.after).toBe("second");
  expect(result.current.warning).toBe("");
  expect(report).not.toHaveBeenCalled();
});
