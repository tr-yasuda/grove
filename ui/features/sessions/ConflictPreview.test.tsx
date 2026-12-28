// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { WorktreeComparison } from "../../../src/modules/workspace/conflicts.ts";
import { ConflictPreview } from "./ConflictPreview.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  {
    status: "unknown",
    overlap: 0,
    label:
      "コミット間の競合は判定できません。Git の対応状況を確認してください。",
  },
  {
    status: "clean",
    overlap: 0,
    label: "コミット間の競合なし。変更パスの重複なし",
  },
  {
    status: "clean",
    overlap: 1,
    label: "コミット間の競合なし。同じパスに変更あり",
  },
  { status: "conflict", overlap: 101, label: "コミット間に競合あり" },
] satisfies {
  status: WorktreeComparison["merge"]["status"];
  overlap: number;
  label: string;
}[])(
  "比較元を変えて比較したとき、履歴と未コミット変更の結果を区別して「$label」と表示する",
  async ({ status, overlap, label }) => {
    const user = userEvent.setup();
    const shownPaths = Array.from(
      { length: Math.min(overlap, 100) },
      (_, index) => `path-${index}.txt`,
    );
    const comparison = {
      first: "b".repeat(40),
      second: "a".repeat(40),
      base: "c".repeat(40),
      merge: {
        status,
        count: status === "conflict" ? 1 : 0,
        paths: status === "conflict" ? ["conflicted.txt"] : [],
      },
      overlap: { count: overlap, paths: shownPaths },
    } satisfies WorktreeComparison;
    const invoke = vi
      .fn<Window["grove"]["invoke"]>()
      .mockResolvedValue(comparison);
    vi.stubGlobal("grove", { invoke });
    render(
      <ConflictPreview
        sessions={["source", "target"].map((id) => ({
          id,
          name: id,
          cwd: "/trees/" + id,
          repo: "/repo",
          base: comparison.base,
          state: "ready",
          archived: 0,
        }))}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "作業ツリー間の競合を確認" }),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "比較元" }),
      "target",
    );
    expect(screen.getByRole("combobox", { name: "比較先" })).toHaveProperty(
      "value",
      "source",
    );
    await user.click(screen.getByRole("button", { name: "競合を確認" }));
    expect(await screen.findByText(label)).toBeTruthy();
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "compareWorktrees",
      "target",
      "source",
    );
    if (overlap)
      await user.click(
        screen.getByText(`未コミットを含む共通パス · ${overlap}`),
      );
    if (status === "conflict")
      await user.click(screen.getByText("Git が競合を報告したパス · 1"));
    expect(screen.queryAllByText("path-0.txt")).toHaveLength(
      Number(overlap > 0),
    );
    expect(screen.queryAllByText("conflicted.txt")).toHaveLength(
      Number(status === "conflict"),
    );
    expect(screen.queryAllByText("先頭のみ表示 · 100/101")).toHaveLength(
      Number(overlap === 101),
    );
  },
);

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
