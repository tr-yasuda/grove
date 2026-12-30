// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { RunningProgram } from "../../../src/modules/runningPrograms/summary.ts";
import { deferred } from "../../../test/deferred.ts";
import { RunningPrograms } from "./RunningPrograms.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const profile: RunningProgram = {
  sessionId: "index",
  sessionName: "索引",
  executionId: "cpu",
  mode: "cpu",
  path: "index.js",
  worktree: "/worktrees/index",
  runner: "node",
  phase: "running",
};

it("一覧の取得失敗を空の一覧と区別し、再読み込みで終了を確認できる", async () => {
  const user = userEvent.setup();
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce([]);
  vi.stubGlobal("grove", { invoke });
  render(<RunningPrograms open={vi.fn()} />);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "取得できません",
  );
  expect(screen.queryByText("実行中のプログラムはありません。")).toBeNull();
  await user.click(screen.getByRole("button", { name: "再読み込み" }));
  await screen.findByText("実行中のプログラムはありません。");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("照合中は他の実行や再読み込みを受け付けず、照合失敗後は一覧を更新できる", async () => {
  const user = userEvent.setup();
  const debug: RunningProgram = {
    ...profile,
    sessionId: "test",
    sessionName: "テスト",
    executionId: "gradle",
    mode: "debug",
    runner: "gradle",
    phase: "paused",
    path: "IndexTest.java",
    worktree: "/worktrees/test",
    gradle: { task: ":lib:test", test: "IndexTest.find" },
  };
  const invoke = vi
    .fn()
    .mockResolvedValueOnce([profile, debug])
    .mockResolvedValueOnce([profile]);
  vi.stubGlobal("grove", { invoke });
  const check = deferred<void>();
  const open = vi.fn(
    async (_program: RunningProgram, report: (message: string) => void) => {
      await check.promise;
      report("選択した実行が終了しました");
    },
  );
  render(<RunningPrograms open={open} />);
  const test = await screen.findByRole("button", {
    name: /一時停止中.*Gradle テスト デバッグ.*IndexTest.find.*IndexTest.java.*:lib:test/,
  });
  const reload = screen.getByRole("button", { name: "再読み込み" });
  await user.click(test);
  await user.click(
    screen.getByRole("button", { name: /Node.js CPU 計測.*index.js/ }),
  );
  await user.click(reload);
  expect(open).toHaveBeenCalledExactlyOnceWith(debug, expect.any(Function));
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => check.resolve());
  expect(screen.getByRole("alert").textContent).toBe(
    "選択した実行が終了しました",
  );
  await user.click(reload);
  expect(screen.queryByRole("button", { name: /IndexTest/ })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
