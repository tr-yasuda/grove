// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { WorktreeManager } from "./WorktreeManager.tsx";
import type { Usage } from "./worktreeScan.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});

it("作業ツリー一覧で失敗を行別に表示し、再計測より古い応答を無視してアーカイブ先を開く", async () => {
  const user = userEvent.setup();
  const stale = deferred<Usage>();
  const usage: Usage = {
    usageKiB: 2048,
    dirty: true,
    untracked: true,
    ignored: false,
    branch: "topic",
    ahead: 3,
    lastActivity: null,
  };
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(stale.promise)
    .mockRejectedValueOnce(Error("missing"))
    .mockResolvedValue(usage);
  vi.stubGlobal("grove", { invoke });
  const navigate = vi.fn();
  const sessions = ["first", "second"].map((id, archived) => ({
    id,
    name: id,
    archived,
    base: "base",
    cwd: "/tmp/" + id,
    repo: "/repo",
    state: "ready" as const,
  }));
  render(<WorktreeManager sessions={sessions} navigate={navigate} />);
  const trigger = screen.getByRole("button", { name: "作業ツリーの管理" });
  expect(invoke).not.toHaveBeenCalled();
  await user.click(trigger);
  expect(await screen.findByText(/所有情報/)).toBeDefined();
  await user.click(screen.getByRole("button", { name: "再計測" }));
  expect(await screen.findByText(/2\/2 · 4.0 MiB/)).toBeDefined();
  await act(async () => {
    stale.resolve({ ...usage, branch: "obsolete" });
    await stale.promise;
  });
  expect(screen.queryByText(/obsolete/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "アーカイブのみ" }));
  expect(screen.queryByText("first")).toBeNull();
  await user.click(screen.getByRole("button", { name: "開く second" }));
  expect(navigate).toHaveBeenCalledWith("second");
  expect(document.activeElement).toBe(trigger);
});

it("作業ツリーの容量と状態を見比べ、未計測の行を末尾にしてから保存済みの候補を開く", async () => {
  const user = userEvent.setup();
  const sessions = ["small", "unknown", "large"].map((id) => ({
    id,
    name: id,
    cwd: "/trees/" + id,
    repo: "/repo",
    base: "base",
    state: "ready" as const,
    archived: 0,
  }));
  const largeUsage: Usage = {
    usageKiB: 2 * 1024 ** 2,
    dirty: false,
    untracked: false,
    ignored: true,
    branch: "",
    ahead: 1,
    lastActivity: 1735689600000,
  };
  const invoke = vi.fn<Window["grove"]["invoke"]>(async (method, id) => {
    if (method === "worktreeUsage") {
      if (id === "unknown") throw Error("missing");
      if (id === "small")
        return {
          ...largeUsage,
          usageKiB: 9,
          branch: "topic",
          lastActivity: null,
        };
      return largeUsage;
    }
    if (method === "candidateIndex")
      return {
        groups: [{ id: "previous", tree: "base", label: "請求集計" }],
        points: [],
      };
    if (method === "candidateBoard")
      return {
        batch: {
          id: "previous",
          tree: "base",
          prompt: "請求額を集計する",
          total: 1,
        },
        candidates: [{ session: sessions[2], canReview: false }],
      };
    throw Error(method);
  });
  vi.stubGlobal("grove", { invoke });
  const navigate = vi.fn();
  render(<WorktreeManager sessions={sessions} navigate={navigate} />);
  await user.click(screen.getByRole("button", { name: "作業ツリーの管理" }));
  const dialog = within(
    screen.getByRole("dialog", { name: "作業ツリーの管理" }),
  );
  expect(await dialog.findByText(/計測済み 2\/3 · 2.00 GiB/)).toBeTruthy();
  expect(dialog.getByText("9 KiB")).toBeTruthy();
  expect(
    dialog.getByText(/detached HEAD · 無視ファイルあり · 変更なし.*最終記録/),
  ).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "容量順" }));
  expect(
    dialog
      .getAllByRole("button", { name: /開く (large|small|unknown)/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["開く large", "開く small", "開く unknown"]);
  await user.click(dialog.getByRole("button", { name: "アーカイブのみ" }));
  expect(dialog.getByText("該当するセッションはありません。")).toBeTruthy();
  await user.click(dialog.getByRole("button", { name: "アーカイブのみ" }));
  await user.click(dialog.getByRole("button", { name: "複数案の作成と比較" }));
  await user.selectOptions(
    dialog.getByRole("combobox", { name: "分岐元セッション" }),
    "small",
  );
  await dialog.findByRole("option", { name: /請求集計/ });
  await user.click(dialog.getByRole("button", { name: "比較を更新" }));
  await user.click(await dialog.findByRole("button", { name: "候補を開く" }));
  expect(navigate).toHaveBeenCalledExactlyOnceWith("large");
  expect(screen.queryByRole("dialog", { name: "作業ツリーの管理" })).toBeNull();
});
