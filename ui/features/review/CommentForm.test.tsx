// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CommentForm, readNote } from "./CommentForm.tsx";

const noteKey = "grove.note.revision-A";
const draft = {
  side: "old",
  start: 7,
  end: 9,
  code: `removed()\n// 離れた行\n${"x".repeat(120)}`,
} as const;
function props() {
  return {
    noteKey,
    draft,
    onComment: vi.fn().mockResolvedValue(undefined),
    onClose: vi.fn(),
    setError: vi.fn(),
  };
}
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("保存に失敗したコメントを同じ版で開き直すと対象範囲と関連情報がすべて復元される", async () => {
  const user = userEvent.setup();
  const p = props();
  p.onComment.mockRejectedValueOnce(new Error("stale revision"));
  const form = render(<CommentForm {...p} />);
  const box = screen.getByRole("textbox", { name: /変更前 · L7–9/ });
  expect(document.activeElement).toBe(box);
  await user.type(box, "  互換性を確認  ");
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(p.setError).toHaveBeenCalledWith("Error: stale revision");
  expect(p.onClose).not.toHaveBeenCalled();
  form.unmount();
  expect(readNote(noteKey)).toEqual({
    anchor: draft,
    text: "  互換性を確認  ",
  });
  expect(readNote("grove.note.revision-B")).toBeUndefined();
  render(<CommentForm {...p} />);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(
    "  互換性を確認  ",
  );
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(p.onComment).toHaveBeenLastCalledWith(
    "old",
    7,
    9,
    draft.code,
    "互換性を確認",
  );
  expect(p.onClose).toHaveBeenCalledOnce();
  expect(localStorage.getItem(noteKey)).toBeNull();
});
it("IMEの変換中は送信せず、空白だけの入力を拒否し、Escapeで取り消せる", async () => {
  const user = userEvent.setup();
  const p = props();
  render(<CommentForm {...p} />);
  const box = screen.getByRole("textbox");
  await user.type(box, "   ");
  await user.keyboard("{Control>}{Enter}{/Control}");
  await user.type(box, "変換中");
  fireEvent.keyDown(box, { key: "Escape", isComposing: true });
  fireEvent.keyDown(box, { key: "Enter", ctrlKey: true, isComposing: true });
  expect(p.onComment).not.toHaveBeenCalled();
  expect(p.onClose).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");
  expect(p.onClose).toHaveBeenCalledOnce();
  expect(localStorage.getItem(noteKey)).toBeNull();
});
it.each([
  ["Escape", { key: "Escape" }],
  ["Ctrl+Enter", { key: "Enter", ctrlKey: true }],
  ["Cmd+Enter", { key: "Enter", metaKey: true }],
] as const)(
  "%sでIMEの変換を確定してもコメントを送信したり閉じたりせず、下書きを残す",
  async (_, shortcut) => {
    const user = userEvent.setup();
    const callbacks = props();
    render(<CommentForm {...callbacks} />);
    const comment = screen.getByRole("textbox");
    await user.type(comment, "変換候補");
    const unhandled = fireEvent.keyDown(comment, {
      ...shortcut,
      isComposing: false,
      keyCode: 229,
    });
    expect(callbacks.onComment).not.toHaveBeenCalled();
    expect(callbacks.onClose).not.toHaveBeenCalled();
    expect(readNote(noteKey)).toEqual({ anchor: draft, text: "変換候補" });
    expect(unhandled).toBe(true);
  },
);
it("保存済みのレビュー位置が壊れていたら無視する", () => {
  localStorage.setItem(
    noteKey,
    JSON.stringify({ anchor: { ...draft, end: 1 }, text: "comment" }),
  );
  expect(readNote(noteKey)).toBeUndefined();
});
