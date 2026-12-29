// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { SessionForm } from "./SessionForm.tsx";
import { ForkHistory } from "./ForkHistory.tsx";
import { RunTasks } from "../build/RunTasks.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});
const tree = "a".repeat(40);
it("新規作成の初期値は HEAD で、選択した版の分岐だけを依頼する", async () => {
  const invoke = vi.fn().mockResolvedValue({ id: "fork" });
  vi.stubGlobal("grove", { invoke });
  const created = vi.fn();
  render(
    <SessionForm
      id="parent"
      source={{
        repo: "/repo",
        name: "親",
        points: [
          { rev: tree, label: "Before", time: 1 },
          { rev: tree, label: "After", time: 2 },
        ],
      }}
      modal="New session"
      initialRepo="/repo"
      initialName="新しい作業"
      created={created}
      close={vi.fn()}
    />,
  );
  expect(
    within(screen.getByRole("combobox", { name: "開始地点" })).getAllByRole(
      "option",
    ),
  ).toHaveLength(2);
  expect(screen.getByRole("button", { name: "セッションを作成" })).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "開始地点" }), {
    target: { value: tree },
  });
  expect(screen.queryByTestId("repo")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "分岐して作成" }));
  await waitFor(() => expect(created).toHaveBeenCalledWith("fork"));
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "forkSession",
    "parent",
    tree,
    "新しい作業",
  );
});
it("分岐元に残った承認は閲覧だけで回答できない", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValue([
      { kind: "approval", time: 1, seq: 1, sid: "parent", text: "grant?" },
    ]);
  vi.stubGlobal("grove", { invoke });
  render(
    <ForkHistory
      agent="Codex"
      id="child"
      origin={{ source: "parent", tree, until: 10, name: "親" }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /分岐元/ }));
  expect(await screen.findByText("grant?")).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("forkHistory", "child", 10);
});

it("分岐元の履歴ページを前後でき、閉じたページの応答は次に開くページに残らない", async () => {
  const user = userEvent.setup();
  const abandoned = deferred<never[]>();
  const firstPage = Array.from({ length: 150 }, (_, index) => ({
    seq: index + 151,
    sid: "parent",
    time: 1,
    kind: "user",
    text: `分岐前の依頼 ${index + 151}`,
  }));
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(firstPage)
    .mockReturnValueOnce(abandoned.promise)
    .mockRejectedValueOnce(Error("read unavailable"))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(firstPage);
  vi.stubGlobal("grove", { invoke });
  render(
    <ForkHistory
      agent="Codex"
      id="child"
      origin={{ source: "parent", tree, until: 300, name: "親" }}
    />,
  );
  const toggle = screen.getByRole("button", {
    name: /分岐元の履歴（閲覧専用）/,
  });
  await user.click(toggle);
  expect(await screen.findByText("分岐前の依頼 300")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "分岐元の以前の履歴" }));
  expect(screen.getByText("読み込み中…")).toBeTruthy();
  await user.click(toggle);
  await user.click(toggle);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "閉じて再試行してください",
  );
  await act(async () => abandoned.resolve([]));
  expect(screen.queryByText("元の履歴はありません。")).toBeNull();
  await user.click(toggle);
  await user.click(toggle);
  expect(await screen.findByText("元の履歴はありません。")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "分岐時点に戻る" }));
  expect(await screen.findByText("分岐前の依頼 300")).toBeTruthy();
  expect(invoke.mock.calls).toEqual([
    ["forkHistory", "child", 300],
    ["forkHistory", "child", 150],
    ["forkHistory", "child", 150],
    ["forkHistory", "child", 150],
    ["forkHistory", "child", 300],
  ]);
});
it("セットアップ手順は同一プロジェクトの定義が一致した場合だけ再選択でき、明示するまで実行しない", async () => {
  const job = {
    key: "one",
    command: "npm run setup",
    group: "npm",
    script: "node build.js",
  };
  const invoke = vi.fn().mockResolvedValue([job]);
  vi.stubGlobal("grove", { invoke });
  const open = (id: string, repo: string) =>
    render(<RunTasks id={id} repo={repo} busy={false} done={vi.fn()} />);
  const initial = open("parent", "/repo");
  fireEvent.click(await screen.findByRole("button", { name: /npm run setup/ }));
  fireEvent.click(screen.getByRole("button", { name: /手順に追加/ }));
  initial.unmount();
  const other = open("other", "/other");
  await screen.findByRole("button", { name: /npm run setup/ });
  expect(screen.queryByRole("button", { name: /^1\./ })).toBeNull();
  other.unmount();
  const child = open("child", "/repo");
  fireEvent.click(await screen.findByRole("button", { name: /^1\./ }));
  expect(screen.getByRole("button", { name: "実行する" })).toBeTruthy();
  expect(invoke.mock.calls.map((args) => args[0])).toEqual([
    "jobs",
    "jobs",
    "jobs",
  ]);
  child.unmount();
  invoke.mockResolvedValue([
    { ...job, key: "changed", script: "node changed.js" },
  ]);
  open("next", "/repo");
  const invalid = await screen.findByRole("button", { name: /^1\./ });
  expect(invalid.hasAttribute("disabled")).toBe(true);
  fireEvent.click(invalid);
  expect(screen.queryByRole("button", { name: "実行する" })).toBeNull();
});

it("分岐元のタスク結果は明細の保持期間を推定せず、元のセッションへ案内する", async () => {
  const invoke = vi.fn().mockResolvedValue([
    {
      kind: "jobResult",
      time: 1,
      seq: 1,
      sid: "parent",
      text: "",
      jobResult: {
        state: "failed",
        command: "npm run test:browser",
        revision: tree,
        locations: [],
        karma: {
          status: "testsFailed",
          passed: 0,
          failed: 1,
          skipped: 0,
          errors: 0,
          suiteErrors: 0,
          countMismatch: false,
          runId: "65fa6ef5-adbe-4bec-bc3b-fece45cee8b2",
        },
      },
    },
  ]);
  vi.stubGlobal("grove", { invoke });
  render(
    <ForkHistory
      agent="Codex"
      id="child"
      origin={{ source: "parent", tree, until: 10, name: "親" }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /分岐元の履歴/ }));
  expect(await screen.findByText(/成功 0 · 失敗 1/)).toBeTruthy();
  expect(
    screen.getByText("詳細を確認するには分岐元のセッションを開いてください。"),
  ).toBeTruthy();
  expect(screen.queryByText(/詳細の保持期間を過ぎています/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Karma のテスト結果を開く" }),
  ).toBeNull();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("forkHistory", "child", 10);
});
