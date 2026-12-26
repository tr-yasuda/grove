// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewToolbar } from "./ReviewToolbar.tsx";

afterEach(cleanup);

it("作業ツリーとステージの内容が異なる間はコミット前の確認方法を表示する", () => {
  const props = {
    editing: false,
    split: true,
    old: "",
    target: "",
    points: [],
    divide: vi.fn(),
    from: vi.fn(),
    to: vi.fn(),
    open: vi.fn(),
  };
  const { rerender } = render(<ReviewToolbar {...props} stagedChangesDiffer />);
  expect(screen.getByRole("status").textContent).toContain(
    "git diff --cached --ignore-submodules=none",
  );
  rerender(<ReviewToolbar {...props} stagedChangesDiffer={false} />);
  expect(screen.queryByRole("status")).toBeNull();
});

it("再表示したコメントの対象版がセッションのチェックポイントになくても表示する", () => {
  render(
    <ReviewToolbar
      editing={false}
      split
      base="initial-base"
      worktree="latest"
      old="older-branch"
      target="older-target"
      points={[]}
      divide={vi.fn()}
      from={vi.fn()}
      to={vi.fn()}
      open={vi.fn()}
    />,
  );
  const revisions = screen.getAllByRole<HTMLSelectElement>("combobox");
  expect(revisions.map((select) => select.value)).toEqual([
    "older-branch",
    "older-target",
  ]);
});
