// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { DraftRecovery } from "./DraftRecovery.tsx";

const backup = {
  key: "worktree-1/file.ts",
  base: "original",
  text: "draft",
  time: 1,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("外部の変更を上書きする復元を防ぎ、下書きは読める状態に保つ", async () => {
  const user = userEvent.setup();
  const onRestore = vi.fn();
  const props = { backup, onRestore, onDiscard: vi.fn() };
  const view = render(<DraftRecovery {...props} after="changed" />);
  expect(screen.queryByRole("button", { name: "下書きを復元" })).toBeNull();
  await user.click(screen.getByText("下書きの内容"));
  const preview = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "下書きの内容",
  });
  expect(preview.readOnly).toBe(true);
  expect(preview.value).toBe(backup.text);
  view.rerender(<DraftRecovery {...props} after={backup.base} />);
  await user.click(screen.getByRole("button", { name: "下書きを復元" }));
  expect(onRestore).toHaveBeenCalledOnce();
  expect(props.onDiscard).not.toHaveBeenCalled();
});
it("下書きの削除前に確認し、削除に失敗しても復元できる状態を保つ", async () => {
  const user = userEvent.setup();
  const discard = vi.fn().mockRejectedValue(new Error("storage failure"));
  vi.spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  render(
    <DraftRecovery
      backup={backup}
      after={backup.base}
      onRestore={vi.fn()}
      onDiscard={discard}
    />,
  );
  const button = screen.getByRole("button", { name: "下書きを破棄" });
  await user.click(button);
  expect(discard).not.toHaveBeenCalled();
  await user.click(button);
  expect(discard).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toContain("storage failure");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "下書きを復元" })
      .disabled,
  ).toBe(false);
});
it.each([
  ["original", true],
  ["pending write", true],
  ["unrelated disk edit", false],
] as const)(
  "書き込み完了の通知が届かなかった場合はディスクの内容「%s」と照合して復元の可否を決める",
  async (after, canRestore) => {
    const user = userEvent.setup();
    const onRestore = vi.fn();
    const pendingDraft = {
      ...backup,
      pendingBase: "pending write",
      text: "subsequent typing",
    };
    render(
      <DraftRecovery
        backup={pendingDraft}
        after={after}
        onRestore={onRestore}
        onDiscard={vi.fn()}
      />,
    );
    expect(onRestore).not.toHaveBeenCalled();
    const restore = screen.queryByRole("button", { name: "下書きを復元" });
    expect(restore !== null).toBe(canRestore);
    await user.click(screen.getByText("下書きの内容"));
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "下書きの内容",
      }).value,
    ).toBe(pendingDraft.text);
    if (restore) await user.click(restore);
    expect(onRestore).toHaveBeenCalledTimes(Number(canRestore));
  },
);
