// @vitest-environment jsdom
import { deferred } from "../../../test/deferred.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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

it("再編集したコメントが容量不足で保存できなくても入力を残し、登録済みの下書きは復元しない", async () => {
  const reply = deferred<void>();
  const original = props();
  original.onComment.mockReturnValue(reply.promise);
  const form = render(<CommentForm {...original} />);
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "登録済み" },
  });
  fireEvent.click(screen.getByRole("button", { name: "コメントを追加" }));
  form.unmount();
  const current = props();
  const edited = render(<CommentForm {...current} />);
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("容量不足", "QuotaExceededError");
    });
  try {
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "新しい入力" },
    });
    expect(current.setError).toHaveBeenCalledWith(
      expect.stringContaining("容量不足"),
    );
    edited.unmount();
    const reopened = props();
    render(<CommentForm {...reopened} />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "新しい入力",
    );
    expect(reopened.setError).toHaveBeenCalledWith(
      expect.stringContaining("容量不足"),
    );
    await act(async () => reply.resolve());
    expect(reopened.onClose).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("新しい入力")).toBeTruthy();
    expect(readNote(noteKey)).toBeUndefined();
  } finally {
    storage.mockRestore();
  }
});

it("保存領域が使えないときも登録中は同じ比較と対象行に入力を復元する", async () => {
  const reply = deferred<void>();
  const original = props();
  original.onComment.mockReturnValue(reply.promise);
  const form = render(<CommentForm {...original} />);
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new DOMException("容量不足", "QuotaExceededError");
    });
  try {
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "未保存" },
    });
    fireEvent.click(screen.getByRole("button", { name: "コメントを追加" }));
    form.unmount();
    expect(readNote(noteKey)).toEqual({ anchor: draft, text: "未保存" });
    expect(readNote("grove.note.other")).toBeUndefined();
  } finally {
    storage.mockRestore();
    await act(async () => reply.resolve());
  }
  expect(readNote(noteKey)).toBeUndefined();
});

it("キャンセルした下書きは同じ比較を開き直しても復元されず、登録もしない", async () => {
  const user = userEvent.setup();
  const callbacks = props();
  const first = render(<CommentForm {...callbacks} />);
  await user.type(screen.getByRole("textbox"), "保留のコメント");
  await user.click(screen.getByRole("button", { name: "キャンセル" }));
  expect(callbacks.onClose).toHaveBeenCalledOnce();
  expect(callbacks.onComment).not.toHaveBeenCalled();
  first.unmount();
  render(<CommentForm {...callbacks} />);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("");
});

it("送信成功後に下書きを消せなければ保存領域の失敗を伝える", async ({
  onTestFinished,
}) => {
  const user = userEvent.setup();
  const callbacks = props();
  render(<CommentForm {...callbacks} />);
  await user.type(screen.getByRole("textbox"), "送信するコメント");
  const remove = vi
    .spyOn(Storage.prototype, "removeItem")
    .mockImplementation(() => {
      throw new DOMException("削除できません", "SecurityError");
    });
  onTestFinished(() => remove.mockRestore());
  await user.click(screen.getByRole("button", { name: "コメントを追加" }));
  expect(callbacks.onComment).toHaveBeenCalledExactlyOnceWith(
    "old",
    7,
    9,
    draft.code,
    "送信するコメント",
  );
  expect(callbacks.setError).toHaveBeenLastCalledWith(
    "SecurityError: 削除できません",
  );
});
