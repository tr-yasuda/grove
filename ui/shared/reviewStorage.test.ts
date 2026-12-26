// @vitest-environment jsdom
import { afterEach, it, expect, vi } from "vitest";
import { writePreference } from "./preferenceStorage.ts";
import {
  REVIEW_BYTES,
  REVIEW_RECORDS,
  readReview,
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
  expect(() => storeDraft("note", "text")).toThrow("denied");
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
