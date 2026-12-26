// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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
