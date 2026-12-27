// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import {
  captureLineBookmark,
  locateLineBookmark,
} from "../editor/lineBookmarkAnchor.ts";
import { useLineBookmarks, type LineBookmark } from "./lineBookmarks.ts";

const storage = vi.hoisted(() => ({
  entries: [] as LineBookmark[],
  nextWrite: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("./bookmarkStorage.ts", () => ({
  storedBookmarks: async (
    _key: IDBValidKey,
    _validate: (candidate: unknown) => boolean,
    change?: (entries: LineBookmark[]) => LineBookmark[],
  ) => {
    if (change) {
      const waiting = storage.nextWrite;
      storage.nextWrite = undefined;
      await waiting?.();
      storage.entries = change(storage.entries);
    }
    return storage.entries;
  },
}));
afterEach(() => {
  cleanup();
  storage.entries = [];
  storage.nextWrite = undefined;
});

it("一覧で解除を開始した時点から、すでに取得した移動要求のIDを使えない", async () => {
  storage.entries = [
    {
      id: "removed",
      path: "notes.txt",
      anchor: await captureLineBookmark("準備\n目印", 2),
    },
  ];
  const { result } = renderHook(() => useLineBookmarks("session"));
  await waitFor(() => expect(result.current.entries).toHaveLength(1));
  const requested = result.current;
  expect(requested.isAvailable("removed")).toBe(true);
  const write = deferred<void>();
  storage.nextWrite = () => write.promise;
  const finish = requested.remove("removed");
  expect(requested.isAvailable("removed")).toBe(false);
  await act(async () => {
    write.resolve();
    await finish;
  });
  expect(result.current.entries).toEqual([]);
  expect(requested.isAvailable("removed")).toBe(false);
});

it("ファイルを保存したあと位置の確定処理が失敗しても、書込前に記録した版と行を照合できる", async () => {
  const original = "準備\n目印\n片付け";
  const text = "準備\n目印を更新\n片付け\n準備\n目印\n片付け";
  storage.entries = [
    {
      id: "target",
      path: "notes.txt",
      anchor: await captureLineBookmark(original, 2),
    },
  ];
  const { result } = renderHook(() => useLineBookmarks("session"));
  await waitFor(() => expect(result.current.entries).toHaveLength(1));
  let finish: (() => Promise<void>) | undefined;
  await act(async () => {
    finish = await result.current.prepareSave(
      "notes.txt",
      text,
      new Map([["target", 2]]),
    );
  });
  expect(storage.entries[0].anchor).toEqual(
    await captureLineBookmark(original, 2),
  );
  await expect(locateLineBookmark(text, storage.entries[0])).resolves.toBe(2);
  storage.nextWrite = async () => {
    throw new Error("Bookmark transaction aborted");
  };
  await expect(finish!()).rejects.toThrow("Bookmark transaction aborted");
  await expect(locateLineBookmark(text, storage.entries[0])).resolves.toBe(2);
});

it("確定処理の失敗後に次のファイル書込も失敗しても、現在のディスク版の位置を再開できる", async () => {
  const initial = "準備\n目印\n片付け";
  const saved = "一行目\n準備\n目印\n片付け";
  const unsaved = "次の保存\n一行目\n準備\n目印\n片付け";
  storage.entries = [
    {
      id: "target",
      path: "notes.txt",
      anchor: await captureLineBookmark(initial, 2),
    },
  ];
  const { result } = renderHook(() => useLineBookmarks("session"));
  await waitFor(() => expect(result.current.entries).toHaveLength(1));
  await act(async () => {
    await result.current.prepareSave(
      "notes.txt",
      saved,
      new Map([["target", 3]]),
    );
  });
  await act(async () => {
    await result.current.prepareSave(
      "notes.txt",
      unsaved,
      new Map([["target", 4]]),
    );
  });
  await expect(locateLineBookmark(initial, storage.entries[0])).resolves.toBe(
    2,
  );
  await expect(locateLineBookmark(saved, storage.entries[0])).resolves.toBe(3);
  await expect(locateLineBookmark(unsaved, storage.entries[0])).resolves.toBe(
    4,
  );
});
