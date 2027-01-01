// @vitest-environment jsdom
import { editor, Range } from "monaco-editor/editor/editor.api.js";
import { expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { captureLineBookmark } from "./lineBookmarkAnchor.ts";
import { trackLineBookmarks, withLineWrapping } from "./lineBookmarkTracker.ts";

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

it("下書きに記録した削除を保持し、古い書式や範囲外の位置を別の行に復元しない", async () => {
  const text = "先頭\n目印\n";
  const model = editor.createModel(text);
  const tracker = trackLineBookmarks(model);
  try {
    tracker.restoreDraft([
      "older format",
      ["deleted", null],
      ["existing", 2],
      ["outside", 4],
      ["other", 1],
    ]);
    tracker.retain(new Set(["deleted", "existing", "outside"]));
    tracker.attach("existing", 1);
    expect(tracker.snapshot()).toEqual(
      new Map([
        ["existing", 2],
        ["deleted", null],
      ]),
    );
    model.pushEditOperations(
      null,
      [{ range: new Range(2, 3, 2, 3), text: "追記" }],
      () => null,
    );
    await model.undo();
    expect(tracker.line("deleted")).toBeUndefined();
    expect(tracker.line("existing")).toBe(2);
    tracker.retain(new Set());
    expect(await tracker.snapshotForSave()).toEqual(new Map());
  } finally {
    tracker.dispose();
    model.dispose();
  }
});

it("過去の保存準備と一致する本文で位置を復元し、確定前の別の読込を取り消す", async () => {
  const initial = "最初\n対象";
  const saved = "追加\n最初\n対象";
  const anchor = await captureLineBookmark(initial, 2);
  const prior = await captureLineBookmark(saved, 3);
  const model = editor.createModel(saved);
  const tracker = trackLineBookmarks(model);
  const released = deferred<void>();
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const original = vi
    .spyOn(crypto.subtle, "digest")
    .mockImplementationOnce(async (algorithm, data) => {
      await released.promise;
      return digest(algorithm, data);
    });
  const entries = new Map([
    [
      "current",
      {
        anchor,
        priorPreparations: [{ version: prior.documentVersion, anchor: prior }],
      },
    ],
  ]);
  try {
    tracker.locate(entries, () => true);
    expect(tracker.resolving()).toBe(true);
    const cancelled = tracker.snapshotForSave();
    expect(tracker.snapshotDraftCandidates(saved)).toEqual([
      [JSON.stringify(["current", 2]), 2],
      [JSON.stringify(["current", 3]), 3],
    ]);
    expect(tracker.snapshotDraftCandidates(initial)).toBeUndefined();
    tracker.locate(entries, () => true);
    await expect(tracker.snapshotForSave()).resolves.toEqual(
      new Map([["current", 3]]),
    );
    released.resolve();
    await expect(cancelled).resolves.toEqual(new Map());
    expect(tracker.line("current")).toBe(3);
    expect(tracker.resolving()).toBe(false);
  } finally {
    released.resolve();
    original.mockRestore();
    tracker.dispose();
    model.dispose();
  }
});

it("下書きに残った未照合位置が欠落している場合は元の行番号から推測しない", async () => {
  const base = "先頭\n目印";
  const anchor = await captureLineBookmark(base, 2);
  const model = editor.createModel("追記\n" + base);
  const tracker = trackLineBookmarks(model);
  try {
    tracker.restoreDraft(undefined, base, []);
    tracker.locate(new Map([["target", { anchor }]]), () => true);
    await expect(tracker.snapshotForSave()).resolves.toEqual(new Map());
    expect(tracker.line("target")).toBeUndefined();
  } finally {
    tracker.dispose();
    model.dispose();
  }
});

it("保存後の追記をUndoしても、末尾の削除前に戻るまで削除した行は戻らない", async () => {
  const model = editor.createModel("先頭\n\n最後");
  const tracker = trackLineBookmarks(model);
  try {
    tracker.attach("empty", 2);
    tracker.attach("last", 3);
    model.pushEditOperations(
      null,
      [{ range: new Range(2, 1, 3, 3), text: "" }],
      () => null,
    );
    model.pushStackElement();
    model.pushEditOperations(
      null,
      [{ range: new Range(1, 1, 1, 1), text: "追記" }],
      () => null,
    );
    model.pushStackElement();
    await model.undo();
    expect(tracker.line("empty")).toBe(2);
    expect(tracker.line("last")).toBeUndefined();
    await model.undo();
    expect(tracker.line("empty")).toBe(2);
    expect(tracker.line("last")).toBe(3);
  } finally {
    tracker.dispose();
    model.dispose();
  }
});
it("空行を囲む前の末尾削除も取り消すと、印は元の空行に残る", async () => {
  const model = editor.createModel("prefix\n\nsuffix");
  const marks = trackLineBookmarks(model);
  try {
    marks.attach("blank", 2);
    model.pushEditOperations(
      null,
      [{ range: new Range(2, 1, 3, 7), text: "" }],
      () => null,
    );
    model.pushStackElement();
    withLineWrapping(model, 2, 2, () => {
      model.pushEditOperations(
        null,
        [{ range: new Range(2, 1, 2, 1), text: "```\n\n```" }],
        () => null,
      );
      return true;
    });
    model.pushStackElement();
    expect(marks.line("blank")).toBe(3);
    await model.undo();
    expect(marks.line("blank")).toBe(2);
    await model.undo();
    expect(model.getValue()).toBe("prefix\n\nsuffix");
    expect(marks.line("blank")).toBe(2);
  } finally {
    marks.dispose();
    model.dispose();
  }
});
