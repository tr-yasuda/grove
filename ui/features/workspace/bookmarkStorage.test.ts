import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { sessionBookmarks } from "./bookmarkStorage.ts";

function browserDatabase(stored: unknown) {
  const get: { result: unknown; onsuccess?: () => void } = { result: stored };
  const store = { get: vi.fn(() => get), put: vi.fn(), delete: vi.fn() };
  const opened = deferred<void>();
  const transaction: {
    error: DOMException | null;
    objectStore: typeof objectStore;
    abort: () => void;
    onabort?: () => void;
    oncomplete?: () => void;
  } = {
    error: null,
    objectStore,
    abort: vi.fn(() => transaction.onabort?.()),
  };
  function objectStore(name: string) {
    if (name === "sessions") return store;
    throw new Error("Unknown bookmark store");
  }
  const database = {
    createObjectStore: vi.fn(objectStore),
    transaction: vi.fn(() => {
      opened.resolve();
      return transaction;
    }),
    close: vi.fn(),
  };
  const request: {
    result: typeof database;
    error: DOMException | null;
    onupgradeneeded?: () => void;
    onsuccess?: () => void;
    onerror?: () => void;
    onblocked?: () => void;
  } = { result: database, error: null };
  const open = vi.fn(() => request);
  vi.stubGlobal("indexedDB", { open });
  async function read() {
    request.onsuccess?.();
    await opened.promise;
    get.onsuccess?.();
  }
  return { database, request, transaction, store, open, read };
}

afterEach(() => vi.unstubAllGlobals());

it("既存バージョンのセッション別ファイル一覧を読み込み、読み取りで書き換えない", async () => {
  const { request, database, store, open, read, transaction } = browserDatabase(
    ["dir/既存.ts"],
  );
  const result = sessionBookmarks("alpha");
  expect(open).toHaveBeenCalledExactlyOnceWith("grove-file-bookmarks", 1);
  request.onupgradeneeded?.();
  expect(database.createObjectStore).toHaveBeenCalledExactlyOnceWith(
    "sessions",
  );
  await read();
  expect(store.get).toHaveBeenCalledExactlyOnceWith("alpha");
  expect(store.put).not.toHaveBeenCalled();
  expect(store.delete).not.toHaveBeenCalled();
  transaction.oncomplete?.();
  await expect(result).resolves.toEqual(["dir/既存.ts"]);
  expect(database.close).toHaveBeenCalledOnce();
});

it.each([
  { stored: undefined, add: true, path: "new.ts", expected: ["new.ts"] },
  {
    stored: ["a.ts", "c.ts", "c.ts"],
    add: true,
    path: "c.ts",
    expected: ["a.ts", "c.ts"],
  },
  { stored: ["old.ts"], add: false, path: "old.ts", expected: [] },
])(
  "記録の更新はブラウザーの保存完了後にだけ一覧へ返す ($path)",
  async ({ stored, add, path, expected }) => {
    const { database, store, transaction, read } = browserDatabase(stored);
    const finished = vi.fn();
    const result = sessionBookmarks("alpha", { path, add }).then(finished);
    await read();
    expect(database.transaction).toHaveBeenCalledExactlyOnceWith(
      "sessions",
      "readwrite",
      { durability: "strict" },
    );
    expect(store.put.mock.calls).toEqual(
      expected.length ? [[expected, "alpha"]] : [],
    );
    expect(store.delete.mock.calls).toEqual(expected.length ? [] : [["alpha"]]);
    await setImmediate();
    expect(finished).not.toHaveBeenCalled();
    transaction.oncomplete?.();
    await result;
    expect(finished).toHaveBeenCalledExactlyOnceWith(expected);
    expect(database.close).toHaveBeenCalledOnce();
  },
);

it.each([{ unexpected: {} }, { unexpected: ["valid.ts", 55] }])(
  "破損した一覧を開いたら保存操作を拒否し、元の記録を上書きしない",
  async ({ unexpected }) => {
    const { database, transaction, store, read } = browserDatabase(unexpected);
    const result = sessionBookmarks("alpha", { path: "new.ts", add: true });
    await Promise.all([
      expect(result).rejects.toThrow(
        errorWithMessage("Bookmark transaction aborted"),
      ),
      read(),
    ]);
    expect(transaction.abort).toHaveBeenCalledOnce();
    expect(store.put).not.toHaveBeenCalled();
    expect(store.delete).not.toHaveBeenCalled();
    expect(database.close).toHaveBeenCalledOnce();
  },
);

it("容量不足でブラウザーが保存を拒んだら成功を返さずデータベースを閉じる", async () => {
  const { database, transaction, read } = browserDatabase(["old.ts"]);
  const result = sessionBookmarks("alpha", { path: "new.ts", add: true });
  const failure = new DOMException(
    "Profile has no remaining storage",
    "QuotaExceededError",
  );
  await Promise.all([
    expect(result).rejects.toBe(failure),
    read().then(() => {
      transaction.error = failure;
      transaction.onabort?.();
    }),
  ]);
  expect(database.close).toHaveBeenCalledOnce();
});

it("他の画面が接続を塞いだ場合は失敗を返し、後から開いた接続を使わず閉じる", async () => {
  const { database, request } = browserDatabase(["old.ts"]);
  const result = sessionBookmarks("alpha");
  request.onblocked?.();
  await expect(result).rejects.toThrow(
    errorWithMessage("Bookmark database is blocked"),
  );
  request.onsuccess?.();
  expect(database.transaction).not.toHaveBeenCalled();
  expect(database.close).toHaveBeenCalledOnce();
});

it("ブラウザーがデータベースへの接続を拒んだ理由を呼び出し側に返す", async () => {
  const { request, database } = browserDatabase(undefined);
  const result = sessionBookmarks("alpha");
  const failure = new DOMException("Storage is disabled", "SecurityError");
  request.error = failure;
  request.onerror?.();
  await expect(result).rejects.toBe(failure);
  expect(database.transaction).not.toHaveBeenCalled();
});
