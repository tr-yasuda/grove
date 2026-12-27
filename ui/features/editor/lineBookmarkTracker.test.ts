// @vitest-environment jsdom
import { editor, Range } from "monaco-editor/editor/editor.api.js";
import { expect, it } from "vitest";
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
