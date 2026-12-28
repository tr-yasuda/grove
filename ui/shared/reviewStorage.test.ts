// @vitest-environment jsdom
import { errorWithMessage } from "../../test/errorWithMessage.ts";
import { afterEach, it, expect, vi } from "vitest";
import { readPreference, writePreference } from "./preferenceStorage.ts";
import {
  REVIEW_BYTES,
  REVIEW_RECORDS,
  readReview,
  readReviewPoint,
  writeReview,
  pruneReviews,
  storeDraft,
} from "./reviewStorage.ts";
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("容量不足なら古いレビュー記録から解放し、既存の下書きを残して依頼を再保存する", () => {
  const warn = vi.fn();
  vi.stubGlobal("alert", warn);

  const old = 'grove.viewed.["old","base"]';
  localStorage.setItem(old, JSON.stringify([["a", "v"]]));
  localStorage.setItem("draftother", JSON.stringify("別の依頼"));
  localStorage.setItem("grove.locale", "ja");
  const original = Storage.prototype.setItem;
  const spy = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (key === "draftpriority" && this.getItem(old))
        throw new DOMException("full", "QuotaExceededError");
      original.call(this, key, value);
    });
  try {
    expect(
      writePreference("draftpriority", "新しい依頼", {
        preserveReviewRecords: true,
      }),
    ).toBe(false);
    expect(localStorage.getItem(old)).toBe(JSON.stringify([["a", "v"]]));
    expect(localStorage.getItem("draftpriority")).toBeNull();

    expect(writePreference("draftpriority", "新しい依頼")).toBe(true);
    expect(localStorage.getItem("draftpriority")).toBe(
      JSON.stringify("新しい依頼"),
    );
    expect(localStorage.getItem("draftother")).toBe(JSON.stringify("別の依頼"));
    expect(localStorage.getItem("grove.locale")).toBe("ja");
    expect(localStorage.getItem(old)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it.each([false, true])(
  "容量不足の依頼は最近開いたファイルの履歴を先に解放する（レビュー記録を保護する設定 %j）",
  (preserveReviewRecords) => {
    const recent = "grove.recentFiles";
    const review = "grove.lastReview.other";
    const prompt = "draftpriority";
    const warn = vi.fn();
    vi.stubGlobal("alert", warn);
    writeReview(review, "a".repeat(40));
    localStorage.setItem(
      recent,
      JSON.stringify([{ sessionId: "session", paths: ["foo.ts"] }]),
    );
    localStorage.setItem("draftother", JSON.stringify("別の依頼"));
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === prompt && this.getItem(recent))
        throw new DOMException("full", "QuotaExceededError");
      original.call(this, key, value);
    });

    expect(
      writePreference(prompt, "新しい依頼", { preserveReviewRecords }),
    ).toBe(true);
    expect(localStorage.getItem(recent)).toBeNull();
    expect(readReview(review)).toBe("a".repeat(40));
    expect(localStorage.getItem("draftother")).toBe(JSON.stringify("別の依頼"));
    expect(localStorage.getItem(prompt)).toBe(JSON.stringify("新しい依頼"));
    expect(warn).not.toHaveBeenCalled();
  },
);

it.each([
  { key: "selected", write: writePreference, read: readPreference },
  {
    key: "grove.plan.draft.session",
    write: writePreference,
    read: readPreference,
  },
  { key: "grove.lastReview.session", write: writeReview, read: readReview },
])(
  "容量不足の際に履歴だけを解放して $key を保存する",
  ({ key, write, read }) => {
    const recent = "grove.recentFiles";
    const other = "grove.lastReview.other";
    localStorage.setItem(recent, "[]");
    writeReview(other, "a".repeat(40));
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      keyToSave,
      value,
    ) {
      if (keyToSave === key && this.getItem(recent) !== null)
        throw new DOMException("full", "QuotaExceededError");
      original.call(this, keyToSave, value);
    });

    expect(write(key, "b".repeat(40))).toBe(true);
    expect(localStorage.getItem(recent)).toBeNull();
    expect(read(key)).toBe("b".repeat(40));
    expect(readReview(other)).toBe("a".repeat(40));
  },
);

it("最近開いたファイルの履歴を保存できなくても下書きの保存失敗を通知しない", () => {
  const warn = vi.fn();
  vi.stubGlobal("alert", warn);
  localStorage.setItem("draftother", JSON.stringify("別の依頼"));
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  expect(writePreference("grove.recentFiles", [])).toBe(false);
  expect(localStorage.getItem("draftother")).toBe(JSON.stringify("別の依頼"));
  expect(warn).not.toHaveBeenCalled();
});

it("旧形式の確認状況も起動時の整理対象とし、他の設定は残す", () => {
  const key = 'grove.viewed.["A","base"]';
  localStorage.setItem(key, JSON.stringify([["src/a.ts", "v1"]]));
  localStorage.setItem("grove.lastReview.A", JSON.stringify("a".repeat(40)));
  localStorage.setItem("grove.viewed.oversized", "あ".repeat(REVIEW_BYTES));
  localStorage.setItem("draftA", "保護");
  pruneReviews();
  expect(readReview(key)).toEqual([["src/a.ts", "v1"]]);
  expect(readReview("grove.lastReview.A")).toBe("a".repeat(40));
  expect(localStorage.getItem("grove.viewed.oversized")).toBeNull();
  expect(localStorage.getItem("draftA")).toBe("保護");
});

it("確認状況と完了地点を合わせて直近の更新だけを保存し、空の記録は削除する", () => {
  vi.spyOn(Date, "now").mockReturnValue(42);
  const key = 'grove.viewed.["A","base"]';
  writeReview(key, [["a", "v1"]]);
  for (let i = 1; i < REVIEW_RECORDS; i++)
    writeReview("grove.lastReview." + i, "b".repeat(40));
  writeReview(key, [["a", "v2"]]);
  writeReview("grove.lastReview.new", "a".repeat(40));
  expect(localStorage.length).toBe(REVIEW_RECORDS);
  expect(readReview(key)).toEqual([["a", "v2"]]);
  expect(localStorage.getItem("grove.lastReview.1")).toBeNull();
  writeReview(key, []);
  expect(localStorage.getItem(key)).toBeNull();
});

it("キーとJSONを含めて容量を守り、大きすぎる記録でほかの記録を消さない", () => {
  const keys = ["grove.viewed.甲", "grove.viewed.乙", "grove.viewed.丙"];
  for (const key of keys)
    expect(
      writeReview(key, [["a", "あ".repeat(Math.floor(REVIEW_BYTES / 6))]]),
    ).toBe(true);
  expect(localStorage.getItem(keys[0])).toBeNull();
  expect(localStorage.length).toBe(2);
  expect(writeReview(keys[2], [["a", "い".repeat(REVIEW_BYTES / 2)]])).toBe(
    false,
  );
  expect(localStorage.getItem(keys[2])).toBeNull();
  expect(localStorage.getItem(keys[1])).not.toBeNull();
});

it("コメント下書きは必要な分だけ解放し、権限エラーでは何も削除しない", () => {
  writeReview("grove.lastReview.old", "a");
  writeReview("grove.lastReview.new", "b");
  const set = vi.spyOn(Storage.prototype, "setItem");
  set.mockImplementationOnce(() => {
    throw new DOMException("denied", "SecurityError");
  });
  expect(() => storeDraft("note", "text")).toThrow(errorWithMessage("denied"));
  expect(localStorage.length).toBe(2);
  set.mockImplementationOnce(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  storeDraft("note", "text");
  expect(localStorage.getItem("note")).toBe("text");
  expect(localStorage.getItem("grove.lastReview.old")).toBeNull();
  expect(readReview("grove.lastReview.new")).toBe("b");
});

it("完了地点の上書き失敗で、前回の地点や古いセッションを消さない", () => {
  const key = "grove.lastReview.session";
  writeReview(key, "a".repeat(40));
  for (let i = 1; i < REVIEW_RECORDS; i++)
    writeReview("grove.lastReview." + i, "b".repeat(40));
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  expect(writeReview(key, "c".repeat(40))).toBe(false);
  expect(readReview(key)).toBe("a".repeat(40));
  expect(writeReview("grove.lastReview.new", "d".repeat(40))).toBe(false);
  expect(localStorage.length).toBe(REVIEW_RECORDS);
  expect(readReview(key)).toBe("a".repeat(40));
});

it("ストレージへの権限を失っても起動時の整理が続き、保存済みの版を誤って表示しない", () => {
  const key = "grove.lastReview.invoice";
  writeReview(key, "4".repeat(64));
  expect(readReviewPoint("invoice")).toBe("4".repeat(64));
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("denied", "SecurityError");
  });
  expect(() => pruneReviews()).not.toThrow();
  expect(readReviewPoint("invoice")).toBe("");
  expect(readPreference("current")).toBeUndefined();
  vi.restoreAllMocks();
  expect(readReviewPoint("invoice")).toBe("4".repeat(64));
});

it("容量不足で確認状況を書き換えられない場合は古い確認済み表示だけを外す", () => {
  const viewed = 'grove.viewed.["invoice","base"]';
  const reviewPoint = "grove.lastReview.invoice";
  writeReview(viewed, [["invoice.ts", "old"]]);
  writeReview(reviewPoint, "4".repeat(40));
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  expect(writeReview(viewed, [["invoice.ts", "new"]])).toBe(false);
  expect(localStorage.getItem(viewed)).toBeNull();
  expect(readReviewPoint("invoice")).toBe("4".repeat(40));
});

it("依頼下書きのディスク書き込み失敗は警告し、保存に成功した後の失敗も通知する", async () => {
  const unavailable = vi
    .fn<() => Promise<void>>()
    .mockRejectedValue(Error("flush failed"));
  const warn = vi.fn();
  vi.stubGlobal("grove", { flushDraftStorage: unavailable });
  vi.stubGlobal("alert", warn);
  const key = "draftinvoice";
  expect(writePreference(key, "請求額を確認する")).toBe(true);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("入力内容をコピーしてください"),
  );

  expect(writePreference(key, "請求額を確認する")).toBe(true);
  expect(unavailable).toHaveBeenCalledTimes(1);
  unavailable.mockResolvedValueOnce(undefined);
  expect(writePreference(key, "請求書を合計する")).toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(writePreference(key, "請求書を一覧にする")).toBe(true);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  expect(readPreference(key)).toBe("請求書を一覧にする");
});

it("最近開いたファイルのディスク書き込みに失敗しても、依頼の保存失敗として警告しない", async () => {
  const unavailable = vi
    .fn<() => Promise<void>>()
    .mockRejectedValue(Error("flush failed"));
  const warn = vi.fn();
  vi.stubGlobal("grove", { flushDraftStorage: unavailable });
  vi.stubGlobal("alert", warn);
  expect(writePreference("grove.recentFiles", [])).toBe(true);
  await expect(unavailable.mock.results[0].value).rejects.toThrow(
    errorWithMessage("flush failed"),
  );
  expect(warn).not.toHaveBeenCalled();
});

it.each([0, 1])(
  "別セッションの復旧コピーが容量を使っても、確認一覧とファイル履歴を残す（確定 %s）",
  (confirmed) => {
    const viewed = 'grove.viewed.["o","b"]';
    const recent = "grove.recentFiles";
    const copy = "grove.prompt.copy.draftb";
    const prompt = "drafto";
    const previous = [["a.ts", "v"]];
    const recentFiles = JSON.stringify([{ sessionId: "r", paths: ["v"] }]);
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      let size = key.length + value.length;
      for (const name of Object.keys(this)) {
        if (name !== key)
          size += name.length + (this.getItem(name)?.length ?? 0);
      }
      if (size > 1000)
        throw new DOMException("fixture quota", "QuotaExceededError");
      original.call(this, key, value);
    });
    expect(writeReview(viewed, previous)).toBe(true);
    localStorage.setItem(recent, recentFiles);
    localStorage.setItem(prompt, JSON.stringify("旧版"));
    const backup = JSON.stringify({
      text: "a".repeat(770),
      revision: 1,
      legacyHash: null,
      confirmed,
    });
    localStorage.setItem(copy, backup);

    const updated = [
      ...previous,
      ["a-new-long-name-for-another-reviewed-file.ts", "another-version"],
    ];
    expect(writeReview(viewed, updated)).toBe(confirmed === 1);
    expect(readReview(viewed)).toEqual(confirmed === 1 ? updated : previous);
    expect(localStorage.getItem(recent)).toBe(recentFiles);
    expect(localStorage.getItem(prompt)).toBe(JSON.stringify("旧版"));
    expect(localStorage.getItem(copy)).toBe(confirmed === 1 ? null : backup);
  },
);
