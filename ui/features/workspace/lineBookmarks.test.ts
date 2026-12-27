// @vitest-environment jsdom
import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { deferred } from "../../../test/deferred.ts";
import {
  captureLineBookmark,
  locateLineBookmark,
} from "../editor/lineBookmarkAnchor.ts";
import { useLineBookmarks, type LineBookmark } from "./lineBookmarks.ts";

const storage = vi.hoisted(() => ({
  entries: [] as LineBookmark[],
  nextWrite: undefined as (() => Promise<void>) | undefined,
  nextRead: undefined as (() => Promise<unknown[]>) | undefined,
}));
vi.mock("./bookmarkStorage.ts", () => ({
  storedBookmarks: async (
    _key: IDBValidKey,
    validate: (candidate: unknown) => candidate is LineBookmark,
    change?: (entries: LineBookmark[]) => LineBookmark[],
  ) => {
    if (change) {
      const waiting = storage.nextWrite;
      storage.nextWrite = undefined;
      await waiting?.();
      storage.entries = change(storage.entries);
    } else if (storage.nextRead) {
      const read = storage.nextRead;
      storage.nextRead = undefined;
      const entries = await read();
      if (!entries.every(validate))
        throw new Error("Unreadable bookmark records");
      return entries;
    }
    return storage.entries;
  },
}));
afterEach(() => {
  cleanup();
  storage.entries = [];
  storage.nextWrite = undefined;
  storage.nextRead = undefined;
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

it("同じ版の同じ行の重複を防ぎ、別ファイルや別の行は追加できる", async () => {
  const { result } = renderHook(() => useLineBookmarks("session"));
  await waitFor(() => expect(result.current.entries).toEqual([]));
  const text = "先頭\n目印";
  await act(async () => {
    await expect(
      result.current.add("original", "file.md", text, 2),
    ).resolves.toBe(true);
    await expect(
      result.current.add("duplicate", "file.md", text, 2),
    ).resolves.toBe(false);
    await expect(
      result.current.add("another-file", "other.md", text, 2),
    ).resolves.toBe(true);
    await expect(
      result.current.add("another-line", "file.md", text, 1),
    ).resolves.toBe(true);
    await expect(
      result.current.add("new-version", "file.md", `${text}\n追記`, 2),
    ).resolves.toBe(true);
  });
  expect(
    result.current.entries?.map(({ id, path, anchor }) => [
      id,
      path,
      anchor.line,
    ]),
  ).toEqual([
    ["new-version", "file.md", 2],
    ["another-line", "file.md", 1],
    ["another-file", "other.md", 2],
    ["original", "file.md", 2],
  ]);
  await act(async () => result.current.rename("original", "後で確認"));
  expect(result.current.entries?.find(({ id }) => id === "original")).toEqual({
    id: "original",
    path: "file.md",
    name: "後で確認",
    anchor: {
      line: 2,
      documentVersion: sha256(text),
      lineVersion: sha256("目印"),
    },
  });
  await act(async () => result.current.rename("original", ""));
  expect(result.current.entries?.every(({ name }) => name === undefined)).toBe(
    true,
  );
  expect(result.current.isAvailable("duplicate")).toBe(false);
});

it("読めない記録は空の一覧にせず、再読込で以前の正しい記録を取得できる", async () => {
  const bookmark = {
    id: "existing",
    path: "notes",
    anchor: {
      line: 1,
      documentVersion: sha256("記録"),
      lineVersion: sha256("記録"),
    },
  };
  storage.nextRead = async () => [
    { ...bookmark, anchor: { ...bookmark.anchor, line: 0 } },
  ];
  const { result } = renderHook(() => useLineBookmarks("session"));
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.loadFailed).toBe(true));
  expect(result.current.entries).toBeUndefined();
  storage.nextRead = async () => [bookmark];
  act(() => result.current.reload());
  expect(result.current.loadFailed).toBe(false);
  await waitFor(() => expect(result.current.entries).toEqual([bookmark]));
  expect(result.current.isAvailable("existing")).toBe(true);
});

it("Aの読込中にBを選ぶと、後から届いたAの失敗と古い行移動要求を破棄する", async () => {
  const blocked = deferred<void>();
  storage.nextRead = async () => {
    await blocked.promise;
    throw new Error("Session A storage is unavailable");
  };
  const { result, rerender } = renderHook(useLineBookmarks, {
    initialProps: "A",
  });
  const old = result.current;
  expect(old.loading).toBe(true);
  const b = {
    id: "b",
    path: "B.txt",
    anchor: { line: 1, documentVersion: sha256("B"), lineVersion: sha256("B") },
  };
  storage.nextRead = async () => [b];
  rerender("B");
  await waitFor(() => expect(result.current.entries).toEqual([b]));
  await act(async () => blocked.resolve());
  expect(result.current.entries).toEqual([b]);
  expect(result.current.loadFailed).toBe(false);
  expect(old.isAvailable("b")).toBe(false);
  rerender("");
  expect(result.current.entries).toBeUndefined();
  expect(result.current.loading).toBe(false);
});

it("1件目の登録が失敗しても後から受け付けた登録は保存できる", async () => {
  const pending = deferred<void>();
  const reachedStorage = deferred<void>();
  storage.nextWrite = async () => {
    reachedStorage.resolve();
    await pending.promise;
    throw new Error("Profile is full");
  };
  const { result } = renderHook(() => useLineBookmarks("session"));
  await waitFor(() => expect(result.current.entries).toEqual([]));
  await act(async () => {
    const first = result.current.add("first", "notes.txt", "行", 1);
    await reachedStorage.promise;
    const second = result.current.add("second", "notes.txt", "続き", 1);
    expect(storage.entries).toEqual([]);
    pending.resolve();
    await expect(first).rejects.toThrow(errorWithMessage("Profile is full"));
    await expect(second).resolves.toBe(true);
  });
  expect(result.current.entries?.map(({ id }) => id)).toEqual(["second"]);
});

it("ファイル保存の完了後は移動した行だけを新しい本文に結び付け、削除した行と別ファイルを区別する", async () => {
  const text = "元の見出し\n削除する行";
  const saved = "新しい先頭\n元の見出し";
  const other = {
    id: "other",
    path: "other.txt",
    anchor: await captureLineBookmark("別のファイル", 1),
  };
  storage.entries = [
    {
      id: "moved",
      path: "notes.txt",
      anchor: await captureLineBookmark(text, 1),
    },
    {
      id: "deleted",
      path: "notes.txt",
      anchor: await captureLineBookmark(text, 2),
    },
    other,
  ];
  const { result } = renderHook(() => useLineBookmarks("session"));
  await waitFor(() => expect(result.current.entries).toHaveLength(3));
  await act(async () => {
    const commit = await result.current.prepareSave(
      "notes.txt",
      saved,
      new Map([
        ["moved", 2],
        ["deleted", null],
      ]),
    );
    await commit();
  });
  const [moved, deleted, unaffected] = result.current.entries!;
  expect(moved.anchor).toEqual({
    line: 2,
    documentVersion: sha256(saved),
    lineVersion: sha256("元の見出し"),
  });
  expect(unaffected).toEqual(other);
  await expect(locateLineBookmark(saved, moved)).resolves.toBe(2);
  await expect(locateLineBookmark(saved, deleted)).resolves.toBeUndefined();
  await expect(locateLineBookmark("別のファイル", unaffected)).resolves.toBe(1);
});

it("記録した行をすべて削除して保存した場合も、別の版の同じ本文へ移動しない", async () => {
  const original = "取り消した明細";
  const contents = "完了";
  const bookmark = {
    id: "only",
    path: "notes.txt",
    anchor: {
      line: 1,
      documentVersion: sha256(original),
      lineVersion: sha256(original),
    },
  };
  storage.entries = [bookmark];
  const { result } = renderHook(() => useLineBookmarks("session"));
  await waitFor(() => expect(result.current.entries).toEqual([bookmark]));
  await act(async () => {
    const finish = await result.current.prepareSave(
      "notes.txt",
      contents,
      new Map([["only", null]]),
    );
    await finish();
  });
  const retained = result.current.entries?.[0];
  expect(retained).toMatchObject({
    id: "only",
    prepared: { version: sha256(contents) },
  });
  expect(retained?.anchor).toEqual(bookmark.anchor);
  await expect(
    locateLineBookmark(contents, retained!),
  ).resolves.toBeUndefined();
  await expect(locateLineBookmark(original, retained!)).resolves.toBe(1);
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
  const originalAnchor = structuredClone(storage.entries[0].anchor);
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
  expect(storage.entries[0].anchor).toEqual(originalAnchor);
  await expect(locateLineBookmark(text, storage.entries[0])).resolves.toBe(2);
  storage.nextWrite = async () => {
    throw new Error("Bookmark transaction aborted");
  };
  await expect(finish!()).rejects.toThrow(
    errorWithMessage("Bookmark transaction aborted"),
  );
  expect(storage.entries[0].anchor).toEqual(originalAnchor);
  await expect(locateLineBookmark(original, storage.entries[0])).resolves.toBe(
    2,
  );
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
