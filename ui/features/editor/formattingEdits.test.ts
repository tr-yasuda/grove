// @vitest-environment jsdom
import { editor } from "monaco-editor/editor/editor.api.js";
import { expect, it } from "vitest";
import { formattingEdits } from "./formattingEdits.ts";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";

it("上下の整形を別々に適用し、中央の同じ行をUndo後も追跡する", async () => {
  const original = editor.createModel("a=1\n// 中央\nb=2");
  const formatted = editor.createModel("a = 1\n// 中央\nb = 2\n");
  const bookmarks = trackLineBookmarks(original);
  try {
    bookmarks.attach("middle", 2);
    const edits = formattingEdits(original, formatted, [
      {
        originalStartLineNumber: 1,
        originalEndLineNumber: 1,
        modifiedStartLineNumber: 1,
        modifiedEndLineNumber: 1,
        charChanges: undefined,
      },
      {
        originalStartLineNumber: 3,
        originalEndLineNumber: 3,
        modifiedStartLineNumber: 3,
        modifiedEndLineNumber: 4,
        charChanges: undefined,
      },
    ]);
    expect(edits).toHaveLength(2);
    original.pushStackElement();
    original.pushEditOperations(null, edits ?? [], () => null);
    original.pushStackElement();
    expect(original.getValue()).toBe(formatted.getValue());
    expect(bookmarks.line("middle")).toBe(2);
    await original.undo();
    expect(original.getValue()).toBe("a=1\n// 中央\nb=2");
    expect(bookmarks.line("middle")).toBe(2);
  } finally {
    bookmarks.dispose();
    original.dispose();
    formatted.dispose();
  }
});

it.each([
  {
    name: "先頭の空行を消して末尾に改行を足す",
    before: "\nconst a=1",
    after: "const a = 1\n",
    changes: [
      {
        originalStartLineNumber: 0,
        originalEndLineNumber: 0,
        modifiedStartLineNumber: 1,
        modifiedEndLineNumber: 1,
      },
      {
        originalStartLineNumber: 2,
        originalEndLineNumber: 2,
        modifiedStartLineNumber: 2,
        modifiedEndLineNumber: 0,
      },
    ],
  },
  {
    name: "末尾に残す空行の手前で余分な空行を消す",
    before: "const s = `hello\n\nworld`\n\n\n",
    after: "const s = `hello\n\nworld`\n",
    changes: [
      {
        originalStartLineNumber: 4,
        originalEndLineNumber: 5,
        modifiedStartLineNumber: 3,
        modifiedEndLineNumber: 0,
      },
    ],
  },
])("$name", ({ before, after, changes }) => {
  const original = editor.createModel(before);
  const formatted = editor.createModel(after);
  try {
    const edits = formattingEdits(
      original,
      formatted,
      changes.map((change) => ({ ...change, charChanges: undefined })),
    );
    expect(edits?.length ?? 0).toBeGreaterThan(0);
    original.applyEdits(edits ?? []);
    expect(original.getValue()).toBe(after);
  } finally {
    original.dispose();
    formatted.dispose();
  }
});

it("差分の一部しか対応付けられないときは編集操作を返さない", () => {
  const original = editor.createModel("a=1\nb=2");
  const replacement = editor.createModel("a = 1\nb = 2");
  try {
    expect(
      formattingEdits(original, replacement, [
        {
          originalStartLineNumber: 1,
          originalEndLineNumber: 1,
          modifiedStartLineNumber: 1,
          modifiedEndLineNumber: 1,
          charChanges: undefined,
        },
      ]),
    ).toBeUndefined();
  } finally {
    original.dispose();
    replacement.dispose();
  }
});
