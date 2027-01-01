// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { editor } from "monaco-editor/editor/editor.api.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubMonacoEnvironment } from "../../../test/monacoEnvironment.ts";
import { CommandLineComparison } from "./CommandLineComparison.tsx";

const files = [
  { path: "/sandbox/original/report.txt", text: "旧版\n" },
  { path: "/sandbox/working/report.txt", text: "変更後\n" },
  { path: "/sandbox/backup/report.txt", text: "控え\n" },
];

beforeEach(() => {
  stubMonacoEnvironment();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  vi.unstubAllGlobals();
});

function openComparison(snapshots = files.slice(0, 2)) {
  render(<CommandLineComparison files={snapshots} onClose={vi.fn()} />);
  return within(screen.getByRole("dialog", { name: "ファイルを比較" }));
}

it("CLI が渡した同名の2ファイルをフルパスで見分け、引数順で読み取れる", () => {
  const dialog = openComparison();
  expect(dialog.getByText(/\/sandbox\/original\/report\.txt/)).toBeTruthy();
  expect(dialog.getByText(/\/sandbox\/working\/report\.txt/)).toBeTruthy();

  const diff = editor.getDiffEditors()[0];
  expect(diff.getModel()?.original.getValue()).toBe("旧版\n");
  expect(diff.getModel()?.modified.getValue()).toBe("変更後\n");
  expect(diff.getOriginalEditor().getRawOptions().readOnly).toBe(true);
  expect(diff.getModifiedEditor().getRawOptions().readOnly).toBe(true);
});

it("3ファイルを全組み合わせで比較し、パスと本文の左右を入れ替えられる", () => {
  const dialog = openComparison(files);
  const select = dialog.getByRole("combobox", {
    name: "比較するファイルの組み合わせ",
  });
  expect(document.activeElement).toBe(select);

  function expectPair(left: number, right: number) {
    const diff = editor.getDiffEditors()[0];
    expect(diff.getModel()?.original.getValue()).toBe(files[left].text);
    expect(diff.getModel()?.modified.getValue()).toBe(files[right].text);
    const earlier = dialog.getByTitle(files[left].path);
    const later = dialog.getByTitle(files[right].path);
    expect(earlier.textContent).toContain(files[left].path);
    expect(later.textContent).toContain(files[right].path);
    expect(earlier.compareDocumentPosition(later)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }

  expectPair(0, 1);
  for (const [left, right] of [
    [0, 2],
    [1, 2],
  ]) {
    const option = dialog.getByRole<HTMLOptionElement>("option", {
      name: `${left + 1} ↔ ${right + 1} · ${files[left].path} ↔ ${files[right].path}`,
    });
    fireEvent.change(select, { target: { value: option.value } });
    expectPair(left, right);
  }
  fireEvent.click(dialog.getByRole("button", { name: "左右を入れ替え" }));
  expectPair(2, 1);
});

it.each([
  [
    "old\ncommon\r\nlast\n",
    "new\r\ncommon\nlast\n",
    "改行コードが異なります。",
  ],
  ["\uFEFFold\n", "new\n", "UTF-8 BOM が異なります。"],
  ["同じ内容\n", "同じ内容\n", "ファイルの内容は同じです。"],
  ["\uFEFF同じ内容\n", "同じ内容\n", "UTF-8 BOM が異なります。"],
  ["同じ内容\r\n", "同じ内容\n", "改行コードが異なります。"],
  ["一\n二\r\n三", "一\r\n二\n三", "改行コードが異なります。"],
  ["\uFEFF同じ内容\r\n", "同じ内容\n", "UTF-8 BOM と改行コードが異なります。"],
])(
  "本文の変更と独立して保存内容の一致と形式の違いを区別する（%j / %j）",
  (left, right, message) => {
    const dialog = openComparison([
      { path: files[0].path, text: left },
      { path: files[1].path, text: right },
    ]);
    expect(dialog.getByText(message)).toBeTruthy();
    expect(dialog.queryAllByText("ファイルの内容は同じです。")).toHaveLength(
      message === "ファイルの内容は同じです。" ? 1 : 0,
    );
  },
);

it("差分計算が中断されたら部分結果を取り除き、同じファイルで再試行できる", async () => {
  const createDiffEditor = editor.createDiffEditor;
  vi.spyOn(editor, "createDiffEditor").mockImplementationOnce((...args) => {
    const diff = createDiffEditor(...args);
    Object.defineProperty(diff, "getDiffComputationResult", {
      value: () => ({ quitEarly: true }),
    });
    return diff;
  });
  const dialog = openComparison();
  expect(await dialog.findByRole("alert")).toHaveProperty(
    "textContent",
    "差分を最後まで計算できませんでした。",
  );
  expect(editor.getDiffEditors()).toHaveLength(0);
  expect(dialog.getByText(files[0].path)).toBeTruthy();
  expect(dialog.getByText(files[1].path)).toBeTruthy();

  fireEvent.click(dialog.getByRole("button", { name: "再試行" }));
  expect(dialog.queryByRole("alert")).toBeNull();
  expect(editor.getDiffEditors()[0].getModel()?.original.getValue()).toBe(
    "旧版\n",
  );
  expect(editor.getDiffEditors()[0].getModel()?.modified.getValue()).toBe(
    "変更後\n",
  );
});

it("Esc の取り消しで比較を閉じ、開く前の位置にフォーカスを戻す", () => {
  function Workspace() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          作業中の操作
        </button>
        {open && (
          <CommandLineComparison
            files={files.slice(0, 2)}
            onClose={() => setOpen(false)}
          />
        )}
      </>
    );
  }

  render(<Workspace />);
  const previousFocus = screen.getByRole("button", { name: "作業中の操作" });
  previousFocus.focus();
  fireEvent.click(previousFocus);

  const dialog = screen.getByRole("dialog", { name: "ファイルを比較" });
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(previousFocus);
  expect(editor.getDiffEditors()).toHaveLength(0);
});
