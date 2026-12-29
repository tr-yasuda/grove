import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import {
  readScratchNote,
  readScratchSummaries,
  readScratchSummary,
  writeScratchNote,
  type ScratchDraft,
} from "./storage.ts";

const draft = {
  id: "2c3fd06c-de40-48da-924e-558d98998ba7",
  name: "請求書",
  body: "前回の見積もりを確認する",
  archived: false,
  language: "plaintext",
} satisfies ScratchDraft;
const { body, ...metadata } = draft;
const savedSummary = { ...metadata, revision: 1 };

// The browser's IndexedDB atomically commits or aborts the transaction. This
// peer supplies its events so a test can keep a commit pending or reject it.
function storagePeer({
  summary,
  text,
  all,
}: { summary?: unknown; text?: unknown; all?: unknown } = {}) {
  const summaryRequest: { result: unknown; onsuccess?: () => void } = {
    result: summary,
  };
  const notes = {
    get: vi.fn(() => summaryRequest),
    getAll: vi.fn(() => ({ result: all })),
    put: vi.fn(),
    createIndex: vi.fn(),
  };
  const bodies = { get: vi.fn(() => ({ result: text })), put: vi.fn() };
  const opened = deferred<void>();
  const transaction: {
    error: DOMException | null;
    objectStore: typeof getStore;
    oncomplete?: () => void;
    onabort?: () => void;
    abort: () => void;
  } = {
    error: null,
    objectStore: getStore,
    abort: vi.fn(() => transaction.onabort?.()),
  };
  function getStore(name: string) {
    if (name === "notes") return notes;
    if (name === "bodies") return bodies;
    throw Error(`未知のストア ${name}`);
  }
  const database = {
    createObjectStore: vi.fn(getStore),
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
  } = { result: database, error: null };
  const open = vi.fn(() => request);
  vi.stubGlobal("indexedDB", { open });
  return {
    notes,
    bodies,
    database,
    transaction,
    request,
    opened: opened.promise,
    summaryRequest,
    open,
  };
}

afterEach(() => vi.unstubAllGlobals());

it("初回の一覧は名前の一意性を持つストアを作り、本文を読み込まずに一覧を返す", async () => {
  const { database, notes, bodies, request, transaction, opened, open } =
    storagePeer({ all: [savedSummary] });
  const list = readScratchSummaries();
  expect(open).toHaveBeenCalledWith("grove-scratch-notes", 1);
  request.onupgradeneeded?.();
  request.onsuccess?.();
  await opened;
  expect(notes.createIndex).toHaveBeenCalledWith("name", "name", {
    unique: true,
  });
  expect(database.createObjectStore).toHaveBeenCalledWith("bodies");
  expect(database.transaction).toHaveBeenCalledWith(["notes"], "readonly");
  expect(bodies.get).not.toHaveBeenCalled();
  transaction.oncomplete?.();
  await expect(list).resolves.toEqual([savedSummary]);
  expect(database.close).toHaveBeenCalledTimes(1);
});

it.each([
  {
    condition: "名前と本文が揃っている",
    summary: savedSummary,
    text: body,
    expected: { summary: savedSummary, body },
  },
  {
    condition: "両方とも消えている",
    summary: undefined,
    text: undefined,
    expected: undefined,
  },
])(
  "$condition 場合は1件の本文だけを取得する",
  async ({ summary, text, expected }) => {
    const { database, notes, bodies, request, transaction, opened } =
      storagePeer({ summary, text });
    const result = readScratchNote(draft.id);
    request.onsuccess?.();
    await opened;
    expect(database.transaction).toHaveBeenCalledWith(
      ["notes", "bodies"],
      "readonly",
    );
    expect(notes.get).toHaveBeenCalledWith(draft.id);
    expect(bodies.get).toHaveBeenCalledWith(draft.id);
    transaction.oncomplete?.();
    await expect(result).resolves.toEqual(expected);
  },
);

it.each([
  { condition: "保存済みのスクラッチを取得できる", summary: savedSummary },
  { condition: "スクラッチが見つからない", summary: undefined },
])(
  "$condition場合も、保存版の照合では本文を読み込まない",
  async ({ summary }) => {
    const { transaction, request, opened, notes, bodies } = storagePeer({
      summary,
    });
    const read = readScratchSummary(draft.id);
    request.onsuccess?.();
    await opened;
    transaction.oncomplete?.();
    await expect(read).resolves.toEqual(summary);
    expect(notes.get).toHaveBeenCalledWith(draft.id);
    expect(bodies.get).not.toHaveBeenCalled();
  },
);

it("対応する本文がなければ空の本文として開かず、読み取りに失敗する", async () => {
  const { database, request, transaction, opened } = storagePeer({
    summary: savedSummary,
  });
  const read = readScratchNote(draft.id);
  request.onsuccess?.();
  await opened;
  transaction.oncomplete?.();
  await expect(read).rejects.toBeInstanceOf(Error);
  expect(database.close).toHaveBeenCalledTimes(1);
});

it("名前を整えて次の版と本文を同じトランザクションに書き、完了した後だけ成功を返す", async () => {
  const {
    database,
    notes,
    bodies,
    request,
    transaction,
    opened,
    summaryRequest,
  } = storagePeer({ summary: savedSummary });
  const settled = vi.fn();
  const save = writeScratchNote(
    { ...draft, name: "  更新した請求書  ", body: "次回の見積もりを確認する" },
    1,
  ).then(settled);
  request.onsuccess?.();
  await opened;
  summaryRequest.onsuccess?.();
  const updated = { ...savedSummary, name: "更新した請求書", revision: 2 };
  expect(database.transaction).toHaveBeenCalledWith(
    ["notes", "bodies"],
    "readwrite",
    { durability: "strict" },
  );
  expect(notes.put).toHaveBeenCalledWith(updated);
  expect(bodies.put).toHaveBeenCalledWith("次回の見積もりを確認する", draft.id);
  await setImmediate();
  expect(settled).not.toHaveBeenCalled();
  transaction.oncomplete?.();
  await save;
  expect(settled).toHaveBeenCalledWith({ status: "saved", summary: updated });
  expect(database.close).toHaveBeenCalledTimes(1);
});

it.each([
  {
    reason: "先に別の画面で保存された",
    summary: savedSummary,
    expectedRevision: 0,
  },
  { reason: "対象が見つからない", summary: undefined, expectedRevision: 1 },
])(
  "$reason 場合は書き込まずに現在の版を返す",
  async ({ summary, expectedRevision }) => {
    const { notes, bodies, request, transaction, opened, summaryRequest } =
      storagePeer({ summary });
    const result = writeScratchNote(draft, expectedRevision);
    request.onsuccess?.();
    await opened;
    summaryRequest.onsuccess?.();
    transaction.oncomplete?.();
    await expect(result).resolves.toEqual({
      status: "changed",
      current: summary,
    });
    expect(notes.put).not.toHaveBeenCalled();
    expect(bodies.put).not.toHaveBeenCalled();
  },
);

it("一意制約で中断された保存を同名エラーとして返す", async () => {
  const { database, request, transaction, opened, summaryRequest } =
    storagePeer();
  const result = writeScratchNote(draft, 0);
  request.onsuccess?.();
  await opened;
  summaryRequest.onsuccess?.();
  transaction.error = new DOMException("名前が重複した", "ConstraintError");
  transaction.onabort?.();
  await expect(result).resolves.toEqual({ status: "duplicate" });
  expect(database.close).toHaveBeenCalledTimes(1);
});

it("本文が書けなくなったら先に追加した名前も同じトランザクションで中断する", async () => {
  const {
    database,
    notes,
    bodies,
    request,
    transaction,
    opened,
    summaryRequest,
  } = storagePeer();
  bodies.put.mockImplementationOnce(() => {
    throw new DOMException("容量不足", "QuotaExceededError");
  });
  const result = writeScratchNote(draft, 0);
  request.onsuccess?.();
  await opened;
  summaryRequest.onsuccess?.();
  await expect(result).rejects.toThrow(
    errorWithMessage("Scratch transaction aborted"),
  );
  expect(notes.put).toHaveBeenCalledWith(savedSummary);
  expect(transaction.abort).toHaveBeenCalledTimes(1);
  expect(database.close).toHaveBeenCalledTimes(1);
});

it("保管先を開けないエラーを一覧なしの状態として扱わない", async () => {
  const { database, request } = storagePeer();
  const result = readScratchSummaries();
  const failure = new DOMException("保管先を開けない", "UnknownError");
  request.error = failure;
  request.onerror?.();
  await expect(result).rejects.toBe(failure);
  expect(database.transaction).not.toHaveBeenCalled();
});
