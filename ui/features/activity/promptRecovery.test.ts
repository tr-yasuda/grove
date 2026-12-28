import { afterEach, expect, it, vi } from "vitest";
import {
  recoverPrompt,
  savePrompt,
  type SavedPrompt,
} from "./promptRecovery.ts";

function profileStorage() {
  const records = new Map<string, SavedPrompt>();
  let failOpen = false;
  let failRead = false;
  let failWrite = false;
  const created = new Set<string>();
  const writes: [string, SavedPrompt][] = [];
  const suspended = new Map<string, (() => void) | undefined>();
  const close = vi.fn();
  const createObjectStore = vi.fn();
  const open = vi.fn((database: string) => {
    const request = {
      result: db,
      error: new Error("open"),
      onsuccess: () => {},
      onerror: () => {},
      onupgradeneeded: () => {},
    };
    queueMicrotask(() => {
      if (failOpen) request.onerror();
      else {
        if (!created.has(database)) {
          created.add(database);
          request.onupgradeneeded();
        }
        request.onsuccess();
      }
    });
    return request;
  });
  const transaction = vi.fn(() => {
    const current = {
      error: new Error("write"),
      oncomplete: () => {},
      onabort: () => {},
      objectStore: () => store,
    };
    const store = {
      get(key: string) {
        const request = {
          result: records.get(key),
          error: new Error("read"),
          onsuccess: () => {},
          onerror: () => {},
        };
        queueMicrotask(() => {
          if (failRead) request.onerror();
          else request.onsuccess();
        });
        return request;
      },
      put(text: SavedPrompt, key: string) {
        writes.push([key, text]);
        const complete = () =>
          queueMicrotask(() => {
            if (failWrite) current.onabort();
            else {
              records.set(key, text);
              current.oncomplete();
            }
          });
        if (suspended.has(key)) suspended.set(key, complete);
        else complete();
      },
    };
    return current;
  });
  const db = {
    close,
    createObjectStore,
    transaction,
  };
  vi.stubGlobal("indexedDB", { open });
  return {
    db,
    open,
    writes,
    pause(key: string) {
      suspended.set(key, undefined);
      return () => {
        const complete = suspended.get(key);
        suspended.delete(key);
        complete?.();
      };
    },
    setFailures({
      open = false,
      read = false,
      write = false,
    }: {
      open?: boolean;
      read?: boolean;
      write?: boolean;
    }) {
      failOpen = open;
      failRead = read;
      failWrite = write;
    },
  };
}

let profile: ReturnType<typeof profileStorage> | undefined;
afterEach(() => {
  vi.unstubAllGlobals();
});

it("依頼の本文と送信後の空文字を、書き込み確定後にセッション別に読み出す", async () => {
  profile = profileStorage();
  expect(await recoverPrompt("north")).toBeUndefined();
  expect(profile.open).toHaveBeenCalledExactlyOnceWith(
    "grove-prompt-recovery.north",
    1,
  );
  expect(profile.db.createObjectStore).toHaveBeenCalledExactlyOnceWith(
    "prompts",
  );
  await savePrompt("north", {
    text: "北の依頼",
    revision: 1,
    legacyHash: null,
  });
  await savePrompt("south", {
    text: "南の依頼",
    revision: 1,
    legacyHash: null,
  });
  expect(profile.db.transaction).toHaveBeenCalledWith("prompts", "readwrite", {
    durability: "strict",
  });
  expect(profile.db.close).toHaveBeenCalledTimes(3);
  expect(profile.open).toHaveBeenCalledWith("grove-prompt-recovery.south", 1);
  expect(await recoverPrompt("north")).toMatchObject({
    text: "北の依頼",
    revision: 1,
  });
  expect(profile.open).toHaveBeenCalledTimes(4);
  await savePrompt("south", { text: "", revision: 2, legacyHash: null });
  expect(await recoverPrompt("north")).toMatchObject({
    text: "北の依頼",
    revision: 1,
  });
  expect(await recoverPrompt("south")).toMatchObject({ text: "", revision: 2 });
});

it("読み書きの失敗を呼び出し元に返し、書き込み中断前の本文を保持する", async () => {
  profile = profileStorage();
  profile.setFailures({ open: true });
  await expect(recoverPrompt("east")).rejects.toThrow("open");
  profile.setFailures({});
  await savePrompt("east", { text: "保存済み", revision: 1, legacyHash: null });
  profile.setFailures({ read: true });
  await expect(recoverPrompt("east")).rejects.toThrow("read");
  profile.setFailures({ write: true });
  await expect(
    savePrompt("east", { text: "失敗した更新", revision: 2, legacyHash: null }),
  ).rejects.toThrow("write");
  expect(await recoverPrompt("east")).toMatchObject({
    text: "保存済み",
    revision: 1,
  });
});

it("別のセッションを待たせず、未着手の編集は集約して試行 ID の確定を保つ", async () => {
  const storage = profileStorage();
  const release = storage.pause("north");
  const draft = (revision: number): SavedPrompt => ({
    text: "本文 " + revision,
    revision,
    legacyHash: null,
  });
  const first = savePrompt("north", draft(1));
  const second = savePrompt("north", draft(2));
  const third = savePrompt("north", draft(3));
  const marker = {
    ...draft(4),
    submissionId: "00000000-0000-4000-8000-000000000001",
  };
  const pending = savePrompt("north", marker);
  const edited = savePrompt("north", draft(5));
  const last = savePrompt("north", draft(6));
  try {
    expect(second).toBe(third);
    expect(edited).toBe(last);
    await savePrompt("south", draft(1));
    expect(await recoverPrompt("south")).toEqual(draft(1));
    expect(storage.writes.filter(([key]) => key === "north")).toEqual([
      ["north", draft(1)],
    ]);
  } finally {
    release();
    await Promise.all([first, second, third, pending, edited, last]);
  }
  expect(
    storage.writes
      .filter(([key]) => key === "north")
      .map(([, record]) => record),
  ).toEqual([draft(1), draft(3), marker, draft(6)]);
  expect(await recoverPrompt("north")).toEqual(draft(6));
});
