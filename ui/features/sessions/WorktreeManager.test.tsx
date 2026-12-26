// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { WorktreeManager } from "./WorktreeManager.tsx";
import type { Usage } from "./worktreeScan.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("作業ツリー一覧で失敗を行別に表示し、再計測より古い応答を無視してアーカイブ先を開く", async () => {
  const user = userEvent.setup();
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
