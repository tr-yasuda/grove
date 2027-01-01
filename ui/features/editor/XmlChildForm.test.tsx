// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { XmlChildForm } from "./XmlChildForm.tsx";
import type { ComponentProps } from "react";

afterEach(cleanup);

function open(overrides?: Partial<ComponentProps<typeof XmlChildForm>>) {
  const props = {
    options: {
      kind: "target",
      element: "item",
      attributes: [],
      hasSiblings: true,
    },
    preview: vi.fn(),
    close: vi.fn(),
    clearError: vi.fn(),
    ...overrides,
  } satisfies ComponentProps<typeof XmlChildForm>;
  const view = render(<XmlChildForm {...props} />);
  return { ...view, ...props };
}

it("子要素名だけを入力すると選択中の要素に不足している空要素をプレビューする", () => {
  const { preview } = open();
  fireEvent.change(screen.getByRole("textbox", { name: "子要素名" }), {
    target: { value: "priority" },
  });
  fireEvent.click(screen.getByRole("button", { name: "プレビュー" }));
  expect(preview).toHaveBeenCalledExactlyOnceWith({
    operation: "child",
    name: "priority",
    value: "",
    siblings: false,
    skipExisting: true,
  });
});

it("兄弟への適用と同名の子要素の追加を明示的に選び、入力したテキストを送る", () => {
  const { preview } = open();
  fireEvent.change(screen.getByRole("textbox", { name: "子要素名" }), {
    target: { value: "config:優先度" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "子要素のテキスト" }), {
    target: { value: " 高&低\n<未設定> " },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "同じ親の同名要素にも適用" }),
  );
  const skipExisting = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "同名の子要素がある場合は追加しない",
  });
  expect(skipExisting.checked).toBe(true);
  fireEvent.click(skipExisting);
  fireEvent.click(screen.getByRole("button", { name: "プレビュー" }));
  expect(preview).toHaveBeenCalledExactlyOnceWith({
    operation: "child",
    name: "config:優先度",
    value: " 高&低\n<未設定> ",
    siblings: true,
    skipExisting: false,
  });
});

it("IME 変換中の Enter でプレビューせず、変換確定後に入力した名前を送る", () => {
  const { preview } = open();
  const name = screen.getByRole("textbox", { name: "子要素名" });
  const form = name.closest("form");
  if (!form) throw Error("子要素を追加するフォームがありません。");

  fireEvent.compositionStart(name);
  fireEvent.change(name, { target: { value: "優先度" } });
  expect(fireEvent.keyDown(name, { key: "Enter", keyCode: 229 })).toBe(false);
  fireEvent.submit(form);
  expect(preview).not.toHaveBeenCalled();

  fireEvent.compositionEnd(name);
  fireEvent.submit(form);
  expect(preview).toHaveBeenCalledExactlyOnceWith({
    operation: "child",
    name: "優先度",
    value: "",
    siblings: false,
    skipExisting: true,
  });
});

it("解析中は重ねてプレビューできず、入力した内容を保って修正できる", () => {
  const { options, preview, clearError, close, rerender } = open();
  const name = screen.getByRole<HTMLInputElement>("textbox", {
    name: "子要素名",
  });
  const form = name.closest("form");
  if (!form) throw Error("子要素を追加するフォームがありません。");
  fireEvent.change(name, { target: { value: "未知:要素" } });

  const props = { options, preview, clearError, close };
  rerender(<XmlChildForm {...props} pending />);
  fireEvent.submit(form);
  expect(preview).not.toHaveBeenCalled();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "プレビュー" })
      .disabled,
  ).toBe(true);

  rerender(<XmlChildForm {...props} error="接頭辞を確認してください。" />);
  expect(name.value).toBe("未知:要素");
  expect(screen.getByRole("alert").textContent).toBe(
    "接頭辞を確認してください。",
  );
  fireEvent.change(name, { target: { value: "要素" } });
  expect(clearError).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "プレビュー" }));
  expect(preview).toHaveBeenCalledExactlyOnceWith({
    operation: "child",
    name: "要素",
    value: "",
    siblings: false,
    skipExisting: true,
  });
});
