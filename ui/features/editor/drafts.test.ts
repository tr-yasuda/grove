import { afterEach, expect, it, vi } from "vitest";
import { getDraft, putDraft, type Draft } from "./drafts.ts";

type TestRequest<T> = {
  result?: T;
  error?: DOMException;
  onsuccess?: () => void;
  onerror?: () => void;
  onupgradeneeded?: () => void;
};

function recoveryDatabase() {
  const saved = new Map<string, Draft>();
  let nextOpenError: DOMException | undefined;
  let readError: DOMException | undefined;
  let writeError: DOMException | undefined;
  let hasStore = false;
  const createObjectStore = vi.fn(() => {
    hasStore = true;
  });
  const emptyConnectionEvents: {
    onversionchange?: () => void;
    onclose?: () => void;
  } = {};
  const close = vi.fn();
  const connection = {
    ...emptyConnectionEvents,
    createObjectStore,
    close,
    transaction: vi.fn(() => {
      const transaction: {
        error?: DOMException;
        oncomplete?: () => void;
        onabort?: () => void;
        objectStore: () => typeof store;
      } = { objectStore: () => store };
      function commit(apply: () => void) {
        queueMicrotask(() => {
          if (writeError) {
            transaction.error = writeError;
            writeError = undefined;
            transaction.onabort?.();
          } else {
            apply();
            transaction.oncomplete?.();
          }
        });
      }
      const store = {
        get(key: string) {
          const request: TestRequest<Draft> = { result: saved.get(key) };
          queueMicrotask(() => {
            if (readError) {
              request.error = readError;
              readError = undefined;
              request.onerror?.();
            } else {
              request.onsuccess?.();
            }
          });
          return request;
        },
        put(draft: Draft) {
          commit(() => saved.set(draft.key, structuredClone(draft)));
        },
        delete(key: string) {
          commit(() => saved.delete(key));
        },
      };
      return transaction;
    }),
  };
  const open = vi.fn(() => {
    const request: TestRequest<typeof connection> = { result: connection };
    queueMicrotask(() => {
      if (nextOpenError) {
        request.error = nextOpenError;
        nextOpenError = undefined;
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
    connection,
    createObjectStore,
    failConnection(error: DOMException) {
      nextOpenError = error;
    },
    failRead(error: DOMException) {
      readError = error;
    },
    failWrite(error: DOMException) {
      writeError = error;
    },
  };
}

let active: ReturnType<typeof recoveryDatabase> | undefined;
afterEach(() => {
  active?.connection.onclose?.();
  active = undefined;
  vi.unstubAllGlobals();
});

it("同じファイル名でもセッションごとに本文とブックマークを復元し、保存した方だけ消す", async () => {
  active = recoveryDatabase();
  const north = JSON.stringify(["north", "report.txt"]);
  const south = JSON.stringify(["south", "report.txt"]);
  await expect(getDraft(north)).resolves.toBeUndefined();
  expect(active.open).toHaveBeenCalledExactlyOnceWith("grove-recovery", 1);
  expect(active.createObjectStore).toHaveBeenCalledExactlyOnceWith("buffers", {
    keyPath: "key",
  });
  const positions: [string, number | null][] = [
    ["moved", 4],
    ["removed", null],
  ];
  const unverified: [string, number | null][] = [
    [JSON.stringify(["maybe", 2]), 3],
  ];
  await expect(
    putDraft(
      north,
      "disk",
      "draft north",
      "pending save",
      positions,
      unverified,
    ),
  ).resolves.toBe(true);
  await expect(putDraft(south, "disk", "draft south")).resolves.toBe(true);
  await expect(getDraft(north)).resolves.toEqual({
    key: north,
    base: "disk",
    pendingBase: "pending save",
    text: "draft north",
    bookmarkPositions: positions,
    unverifiedBookmarkPositions: unverified,
    time: expect.any(Number),
  });
  await expect(putDraft(north, "draft north", "draft north")).resolves.toBe(
    false,
  );
  await expect(getDraft(north)).resolves.toBeUndefined();
  await expect(getDraft(south)).resolves.toMatchObject({
    key: south,
    base: "disk",
    text: "draft south",
  });
});

it("保存中のUndoは旧版に戻っていても下書きに残し、確認後に不要になったコピーを消す", async () => {
  active = recoveryDatabase();
  const key = JSON.stringify(["work", "report.txt"]);
  await expect(putDraft(key, "disk", "disk", "in flight")).resolves.toBe(true);
  await expect(getDraft(key)).resolves.toMatchObject({
    base: "disk",
    pendingBase: "in flight",
    text: "disk",
  });
  await expect(putDraft(key, "disk", "disk", "disk")).resolves.toBe(false);
  await expect(getDraft(key)).resolves.toBeUndefined();
});

it("接続、読込、保存の失敗を伝え、以前の下書きを保持して再試行できる", async () => {
  active = recoveryDatabase();
  const key = JSON.stringify(["work", "report.txt"]);
  const blocked = new DOMException("Unavailable", "UnknownError");
  active.failConnection(blocked);
  await expect(getDraft(key)).rejects.toBe(blocked);
  await expect(putDraft(key, "base", "previous")).resolves.toBe(true);
  active.failRead(blocked);
  await expect(getDraft(key)).rejects.toBe(blocked);
  const full = new DOMException("Storage full", "QuotaExceededError");
  active.failWrite(full);
  await expect(putDraft(key, "base", "latest")).rejects.toBe(full);
  await expect(getDraft(key)).resolves.toMatchObject({ text: "previous" });
  await expect(putDraft(key, "base", "latest")).resolves.toBe(true);
  await expect(getDraft(key)).resolves.toMatchObject({ text: "latest" });

  active.connection.onversionchange?.();
  expect(active.close).toHaveBeenCalledOnce();
  await expect(getDraft(key)).resolves.toMatchObject({ text: "latest" });
  expect(active.open).toHaveBeenCalledTimes(3);
  active.connection.onclose?.();
  await expect(getDraft(key)).resolves.toMatchObject({ text: "latest" });
  expect(active.open).toHaveBeenCalledTimes(4);
});
