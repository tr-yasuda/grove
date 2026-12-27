// @vitest-environment jsdom
import { editor, Range } from "monaco-editor/editor/editor.api.js";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { captureLineBookmark } from "./lineBookmarkAnchor.ts";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";

it("未保存の編集中に同じ本文が別の行にあっても、登録した行を追跡する", () => {
  const model = editor.createModel("目印\n準備\n目印\n片付け");
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("first", 1);
    bookmarks.attach("target", 3);
    model.applyEdits([{ range: new Range(3, 1, 3, 1), text: "別の行\n" }]);
    expect(bookmarks.line("first")).toBe(1);
    expect(bookmarks.line("target")).toBe(4);
  } finally {
    bookmarks.dispose();
    model.dispose();
  }
});

it("登録した行が削除されても、隣接する行へ移さない", () => {
  const model = editor.createModel("目印\n目印\n片付け");
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("deleted", 2);
    model.applyEdits([{ range: new Range(2, 1, 3, 1), text: "" }]);
    expect(bookmarks.line("deleted")).toBeUndefined();
  } finally {
    bookmarks.dispose();
    model.dispose();
  }
});

it("削除のUndoで元の版を復元したら同じ行の装飾を復元する", async () => {
  const model = editor.createModel("目印\n目印\n片付け");
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("restored", 2);
    model.pushStackElement();
    model.pushEditOperations(
      null,
      [{ range: new Range(2, 1, 3, 1), text: "" }],
      () => null,
    );
    model.pushStackElement();
    expect(bookmarks.line("restored")).toBeUndefined();
    await model.undo();
    expect(model.getValue()).toBe("目印\n目印\n片付け");
    expect(bookmarks.line("restored")).toBe(2);
  } finally {
    bookmarks.dispose();
    model.dispose();
  }
});

it("空の最終行を消しても、その前の行へブックマークを移さない", () => {
  const model = editor.createModel("before\n");
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.attach("empty", 2);
    model.applyEdits([{ range: new Range(1, 7, 2, 1), text: "" }]);
    expect(bookmarks.line("empty")).toBeUndefined();
  } finally {
    bookmarks.dispose();
    model.dispose();
  }
});

it("最初の照合中に入力しても位置を追跡し、保存開始後の入力は保存位置に含めない", async () => {
  const model = editor.createModel("準備\n目印\n片付け");
  const bookmarks = trackLineBookmarks(model);
  const anchor = await captureLineBookmark(model.getValue(), 2);
  const release = deferred<void>();
  const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
  const digest = vi
    .spyOn(crypto.subtle, "digest")
    .mockImplementationOnce(async (algorithm, input) => {
      await release.promise;
      return originalDigest(algorithm, input);
    });
  try {
    bookmarks.locate(new Map([["target", { anchor }]]), () => true);
    model.applyEdits([
      { range: new Range(1, 1, 1, 1), text: "保存する追記\n" },
    ]);
    const saved = bookmarks.snapshotForSave();
    expect(bookmarks.line("target")).toBeUndefined();
    model.applyEdits([
      { range: new Range(1, 1, 1, 1), text: "保存後の追記\n" },
    ]);
    release.resolve();
    await expect(saved).resolves.toEqual(new Map([["target", 3]]));
    expect(bookmarks.line("target")).toBe(4);
  } finally {
    digest.mockRestore();
    bookmarks.dispose();
    model.dispose();
  }
});

it("下書きの位置は一覧の読込まで非表示で追跡し、残っているIDだけ復元する", () => {
  const model = editor.createModel("準備\n目印\n片付け");
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.restoreDraft([
      ["current", 2],
      ["removed", 3],
    ]);
    model.applyEdits([
      { range: new Range(1, 1, 1, 1), text: "読込中の追記\n" },
    ]);
    expect(bookmarks.line("current")).toBeUndefined();
    expect(bookmarks.snapshot()).toEqual(
      new Map([
        ["current", 3],
        ["removed", 4],
      ]),
    );
    bookmarks.retain(new Set(["current"]));
    expect(bookmarks.line("current")).toBe(3);
    expect(bookmarks.snapshot()).toEqual(new Map([["current", 3]]));
  } finally {
    bookmarks.dispose();
    model.dispose();
  }
});

it("下書きに記録した未照合の位置を元の本文で照合し、別の行を選ばない", async () => {
  const base = "準備\n目印\n片付け";
  const edited = "追加\n準備\n目印\n片付け";
  const anchor = await captureLineBookmark(base, 2);
  const model = editor.createModel(edited);
  const bookmarks = trackLineBookmarks(model);
  try {
    bookmarks.restoreDraft(undefined, base, [
      [JSON.stringify(["target", 2]), 3],
    ]);
    bookmarks.locate(new Map([["target", { anchor }]]), () => true);
    await expect(bookmarks.snapshotForSave()).resolves.toEqual(
      new Map([["target", 3]]),
    );
    expect(bookmarks.line("target")).toBe(3);
  } finally {
    bookmarks.dispose();
    model.dispose();
  }
});

it("末尾の行を削除しても直前の空行は残り、末尾の空行自体には移動しない", async () => {
  const model = editor.createModel("先頭\n\n最終行");
  const bookmarks = trackLineBookmarks(model);
  const trailing = editor.createModel("先頭\n\n");
  const trailingBookmarks = trackLineBookmarks(trailing);
  try {
    bookmarks.attach("before", 2);
    model.pushStackElement();
    model.pushEditOperations(
      null,
      [{ range: new Range(2, 1, 3, 4), text: "" }],
      () => null,
    );
    model.pushStackElement();
    expect(bookmarks.line("before")).toBe(2);
    await model.undo();
    expect(bookmarks.line("before")).toBe(2);
    model.applyEdits([{ range: new Range(1, 3, 2, 1), text: "" }]);
    expect(bookmarks.line("before")).toBeUndefined();
    trailingBookmarks.attach("last", 3);
    trailing.applyEdits([{ range: new Range(2, 1, 3, 1), text: "" }]);
    expect(trailingBookmarks.line("last")).toBeUndefined();
  } finally {
    trailingBookmarks.dispose();
    trailing.dispose();
    bookmarks.dispose();
    model.dispose();
  }
});
