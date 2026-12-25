// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReviewToolbar } from "./ReviewToolbar.tsx";

afterEach(cleanup);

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
