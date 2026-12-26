// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ConflictPreview } from "./ConflictPreview.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("同じリポジトリだけを選べて、競合ファイルが空でも競合扱いを維持する", async () => {
  const user = userEvent.setup();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({
      first: "one",
      second: "two",
      base: "base",
      merge: { status: "conflict", count: 0, paths: [] },
      overlap: { count: 0, paths: [] },
    })
    .mockRejectedValueOnce(Error("busy"));
  vi.stubGlobal("grove", { invoke });
  const sessions = ["a", "b", "c", "foreign"].map((id) => ({
    name: id,
    id,
    base: "base",
    cwd: "/tmp/" + id,
    repo: id === "foreign" ? "/other" : "/repo",
    state: "ready" as const,
    archived: 0,
  }));
  render(<ConflictPreview sessions={sessions} />);
  await user.click(
    screen.getByRole("button", { name: "作業ツリー間の競合を確認" }),
  );
  expect(screen.queryByRole("option", { name: "foreign" })).toBeNull();
  const compare = screen.getByRole("button", { name: "競合を確認" });
  await user.click(compare);
  expect(invoke).toHaveBeenCalledWith("compareWorktrees", "a", "b");
  expect(await screen.findByText("コミット間に競合あり")).toBeDefined();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "比較先" }),
    "c",
  );
  expect(screen.queryByText("コミット間に競合あり")).toBeNull();
  await user.click(compare);
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(invoke).toHaveBeenLastCalledWith("compareWorktrees", "a", "c");
});
