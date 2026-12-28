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
  editing = true,
) {
  vi.stubGlobal("grove", { on: () => () => {}, invoke });
  const opened = vi.fn();
  const report = vi.fn();
  const canReload = vi.fn(() => true);
  const options = {
    id: "session",
    base: "base",
    rev: "target",
    editing,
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

it("デコードに失敗した画像だけを読み直し、専用画面の Java クラスをテキストとして読まない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce("data:image/png;base64,old")
    .mockResolvedValueOnce("data:image/png;base64,new");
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
  expect(result.current.preview?.key).not.toBe(result.current.key);
  expect(result.current.warning).toBe("");
  expect(result.current.compiled).toBe(true);
  expect(result.current.isImage).toBe(false);
  expect(invoke.mock.calls).toEqual([
    ["image", "session", "icon.PNG"],
    ["image", "session", "icon.PNG"],
  ]);
});

it.each(["Sample.class", "library.jar"])(
  "%s を文字コード指定や通常テキストの読み込みに渡さず再読み込みする",
  (path) => {
    const invoke = vi.fn();
    const { result } = previewWorkspace(invoke, path);
    expect(result.current.canChooseEncoding).toBe(false);
    expect(result.current.openWithEncoding).toBeUndefined();
    const key = result.current.key;
    act(() => result.current.reloadPreview(undefined, "shift_jis"));
    expect(result.current.key).not.toBe(key);
    expect(invoke).not.toHaveBeenCalled();
  },
);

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

it("ファイルの読み取りエラーや比較の失敗には文字コードの選択を出さない", async () => {
  const invoke = vi.fn().mockRejectedValue(new Error("8 MiB を超えています"));
  const { result, unmount } = previewWorkspace(invoke, "oversized.txt");
  await waitFor(() => expect(result.current.warning).toContain("8 MiB"));
  expect(result.current.canChooseEncoding).toBeFalsy();
  unmount();
  invoke.mockRejectedValue(new Error("比較できません"));
  const review = previewWorkspace(invoke, "legacy.txt", false);
  await waitFor(() => expect(review.result.current.warning).toContain("比較"));
  expect(review.result.current.canChooseEncoding).toBeFalsy();
  expect(review.result.current.openWithEncoding).toBeUndefined();
});

it("文字コードを指定した応答を A から B を経由して開き直した A に適用しない", async () => {
  const first = deferred<string>();
  const invoke = vi.fn(async (method, _session, path) => {
    if (method === "readWithEncoding") return first.promise;
    return path === "draft.txt" ? "編集中の本文" : undefined;
  });
  const { result, select } = previewWorkspace(invoke, "legacy.txt");
  await waitFor(() => expect(result.current.canChooseEncoding).toBe(true));
  act(() => {
    void result.current.openWithEncoding?.("utf-16");
  });
  expect(invoke).toHaveBeenLastCalledWith(
    "readWithEncoding",
    "session",
    "legacy.txt",
    "utf-16",
  );
  select("draft.txt");
  await waitFor(() =>
    expect(result.current.preview?.after).toBe("編集中の本文"),
  );
  select("legacy.txt");
  await waitFor(() => expect(result.current.canChooseEncoding).toBe(true));
  await act(async () => first.resolve("古い応答"));
  expect(result.current.preview?.after).not.toBe("古い応答");
  expect(invoke).toHaveBeenLastCalledWith(
    "readEditorText",
    "session",
    "legacy.txt",
  );
});

it("文字コード変更の待機中に編集した本文と開始前のエディターを保持する", async () => {
  const encodingRead = deferred<string>();
  const oldRefresh = deferred<string>();
  const invoke = vi
    .fn()
    .mockResolvedValueOnce("元の本文")
    .mockReturnValueOnce(oldRefresh.promise)
    .mockReturnValueOnce(encodingRead.promise);
  const { result, canReload } = previewWorkspace(invoke, "legacy.txt");
  await waitFor(() => expect(result.current.preview?.after).toBe("元の本文"));
  const key = result.current.key;
  act(() => {
    void result.current.reloadPreview();
  });
  act(() => {
    void result.current.openWithEncoding?.("shift_jis");
  });
  expect(invoke).toHaveBeenCalledTimes(3);
  await act(async () => oldRefresh.resolve("先に要求した再読み込み"));
  expect(result.current.preview?.after).toBe("元の本文");
  canReload.mockReturnValue(false);
  await act(async () => encodingRead.resolve("別の文字コードの本文"));
  expect(result.current.preview?.after).toBe("元の本文");
  expect(result.current.key).toBe(key);

  act(() => {
    void result.current.openWithEncoding?.("shift_jis");
  });
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("別の文字コードで同じ本文を読めても読み取り専用に切り替える", async () => {
  const invoke = vi.fn().mockResolvedValue("ASCII");
  const { result } = previewWorkspace(invoke, "example.txt");
  await waitFor(() => expect(result.current.preview?.after).toBe("ASCII"));
  const original = result.current.key;
  await act(async () => result.current.openWithEncoding?.("shift_jis"));
  expect(result.current.preview?.after).toBe("ASCII");
  expect(result.current.preview?.encoding).toBe("shift_jis");
  expect(result.current.key).not.toBe(original);
});

it("通常表示で文字コードが合わなければ本文を保ち、切り替え成功時に同じエディターのエラーを消す", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce("original")
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce("decoded");
  const { result, report } = previewWorkspace(invoke, "example.txt");
  await waitFor(() => expect(result.current.preview?.after).toBe("original"));
  const original = result.current.key;
  await act(async () => result.current.openWithEncoding?.("utf-16"));
  expect(report).not.toHaveBeenCalled();
  expect(result.current.encodingError).toContain("指定した文字コード");
  expect(result.current.preview?.after).toBe("original");
  expect(result.current.preview?.encoding).toBeUndefined();
  expect(result.current.key).toBe(original);

  await act(async () => result.current.openWithEncoding?.("shift_jis"));
  expect(result.current.encodingError).toBeUndefined();
  expect(result.current.preview?.after).toBe("decoded");
});

it.for([
  { entry: "通常表示", initial: "original" },
  { entry: "読み込みエラー", initial: undefined },
])(
  "入口が「$entry」のとき、文字コードの読み込み中に更新すると同じ指定で新しい本文を読む",
  async ({ initial }) => {
    const stale = deferred<string>();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce("fresh");
    const { result } = previewWorkspace(invoke, "example.txt");
    await waitFor(() => {
      expect(result.current.preview?.after).toBe(initial);
      expect(!!result.current.canChooseEncoding).toBe(initial === undefined);
    });
    act(() => {
      void result.current.openWithEncoding?.("shift_jis");
    });
    expect(invoke).toHaveBeenLastCalledWith(
      "readWithEncoding",
      "session",
      "example.txt",
      "shift_jis",
    );
    await act(async () => result.current.reloadPreview());
    expect(invoke.mock.calls).toEqual([
      ["readEditorText", "session", "example.txt"],
      ["readWithEncoding", "session", "example.txt", "shift_jis"],
      ["readWithEncoding", "session", "example.txt", "shift_jis"],
    ]);
    expect(result.current.preview?.after).toBe("fresh");
    await act(async () => stale.resolve("stale"));
    expect(result.current.preview?.after).toBe("fresh");
    expect(result.current.preview?.encoding).toBe("shift_jis");
  },
);
