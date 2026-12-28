// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type {
  ComposeLogs,
  ComposeStatus,
} from "../../../src/modules/compose/api.ts";
import { deferred } from "../../../test/deferred.ts";
import { ComposeServices } from "./ComposeServices.tsx";

const context = { name: "local", host: "unix:///tmp/local.sock" };
const replacementContext = {
  name: "testing",
  host: "unix:///tmp/testing.sock",
};
const stoppedContainer = {
  id: "a".repeat(64),
  project: "orders",
  service: "worker",
  name: "orders-worker-1",
  state: "exited",
};
const runningContainer = {
  ...stoppedContainer,
  id: "b".repeat(64),
  state: "running",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("状態取得を中断すると同じ要求だけを取り消し、確認をやり直せる", async () => {
  const pendingStatus = deferred<ComposeStatus>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(pendingStatus.promise)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ kind: "status", context, containers: [] });
  vi.stubGlobal("grove", { invoke });
  render(
    <ComposeServices
      session="orders"
      worktree="/worktrees/orders"
      close={() => {}}
    />,
  );
  const user = userEvent.setup();
  const refresh = screen.getByRole("button", { name: "状態を取得" });
  expect(invoke).not.toHaveBeenCalled();
  await user.click(refresh);
  expect(screen.getByRole("status").textContent).toBe("状態を取得中…");
  expect(refresh.getAttribute("aria-disabled")).toBe("true");
  await user.click(refresh);
  const [[operation, session, request]] = invoke.mock.calls;
  expect([operation, session]).toEqual(["composeStatus", "orders"]);
  expect(request).toEqual(expect.any(String));
  expect(invoke).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole("button", { name: "中断" }));
  expect(invoke).toHaveBeenLastCalledWith("composeCancel", "orders", request);
  await act(() => pendingStatus.resolve({ kind: "cancelled" }));
  expect(screen.getByRole("status").textContent).toBe("取得を中断しました。");
  expect(document.activeElement).toBe(refresh);
  await user.keyboard("{Enter}");
  expect(invoke).toHaveBeenLastCalledWith(
    "composeStatus",
    "orders",
    expect.any(String),
  );
  expect(invoke.mock.lastCall?.[2]).not.toBe(request);
  expect((await screen.findByRole("status")).textContent).toBe(
    "この作業ツリーを使う Compose コンテナが見つかりません。",
  );
});

test("同名のコンテナが置き換わったら一覧を取り直し、新しい接続先とコンテナ ID でログを読む", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({
      kind: "status",
      context,
      containers: [stoppedContainer],
    })
    .mockResolvedValueOnce({ kind: "changed" })
    .mockResolvedValueOnce({
      kind: "status",
      context: replacementContext,
      containers: [runningContainer],
    })
    .mockResolvedValueOnce({
      kind: "logs",
      text: "注文の再試行を完了",
      truncated: true,
    });
  vi.stubGlobal("grove", { invoke });
  render(
    <ComposeServices
      session="orders"
      worktree="/worktrees/orders"
      close={() => {}}
    />,
  );
  const user = userEvent.setup();
  const refresh = screen.getByRole("button", { name: "状態を取得" });
  const logButton = () =>
    screen.getByRole("button", { name: "orders-worker-1 のログを表示" });
  await user.click(refresh);
  const stopped = within(
    screen.getByRole("region", { name: "サービス worker" }),
  );
  expect(stopped.getByText("終了")).toBeDefined();
  await user.click(logButton());
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /接続先またはコンテナが変わりました/,
  );
  expect(invoke).toHaveBeenLastCalledWith(
    "composeLogs",
    "orders",
    expect.any(String),
    {
      context,
      container: {
        id: "a".repeat(64),
        project: "orders",
        service: "worker",
        name: "orders-worker-1",
      },
    },
  );

  await user.click(refresh);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("実行中")).toBeDefined();
  expect(screen.getByText("unix:///tmp/testing.sock")).toBeDefined();
  await user.click(logButton());
  expect(invoke).toHaveBeenLastCalledWith(
    "composeLogs",
    "orders",
    expect.any(String),
    {
      context: replacementContext,
      container: {
        id: "b".repeat(64),
        project: "orders",
        service: "worker",
        name: "orders-worker-1",
      },
    },
  );
  const logs = screen.getByRole("region", {
    name: "orders-worker-1 の末尾ログ",
  });
  expect(within(logs).getByText("注文の再試行を完了")).toBeDefined();
  expect(within(logs).getByText(/ログの先頭を省略/)).toBeDefined();
  expect(document.activeElement).toBe(logs);
});

test("セッションを切り替えると取得を中断し、同名コンテナの古いログを表示しない", async () => {
  const oldLogs = deferred<ComposeLogs>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({
      kind: "status",
      context,
      containers: [stoppedContainer],
    })
    .mockReturnValueOnce(oldLogs.promise)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({
      kind: "status",
      context,
      containers: [runningContainer],
    })
    .mockResolvedValueOnce({
      kind: "logs",
      text: "新しい作業ツリーの注文",
      truncated: false,
    });
  vi.stubGlobal("grove", { invoke });
  const view = render(
    <ComposeServices
      key="before"
      session="before"
      worktree="/worktrees/before"
      close={() => {}}
    />,
  );
  const user = userEvent.setup();
  const refresh = () => screen.getByRole("button", { name: "状態を取得" });
  const logButton = () =>
    screen.getByRole("button", { name: "orders-worker-1 のログを表示" });
  await user.click(refresh());
  await user.click(logButton());
  expect(screen.getByRole("status").textContent).toBe("ログを取得中…");
  const [, , request] = invoke.mock.calls[1];
  view.rerender(
    <ComposeServices
      key="after"
      session="after"
      worktree="/worktrees/after"
      close={() => {}}
    />,
  );
  expect(invoke).toHaveBeenLastCalledWith("composeCancel", "before", request);
  expect(
    screen.queryByRole("button", { name: "orders-worker-1 のログを表示" }),
  ).toBeNull();

  await user.click(refresh());
  await user.click(logButton());
  await act(() =>
    oldLogs.resolve({
      kind: "logs",
      text: "古い作業ツリーの注文",
      truncated: false,
    }),
  );
  expect(screen.getByText("/worktrees/after")).toBeDefined();
  expect(screen.getByText("新しい作業ツリーの注文")).toBeDefined();
  expect(screen.queryByText("古い作業ツリーの注文")).toBeNull();
});

test.each([
  ["worktree", /対象のセッションを開き直して/],
  ["remote", /Unix ソケットを使うローカル Docker/],
  ["dockerMissing", /Docker が PATH にある環境/],
  ["timeout", /Docker の応答が8秒以内に完了しませんでした/],
  ["busy", /Docker から取得中です/],
  ["failed", /接続先と接続権限を確認して再試行/],
] as const)(
  "状態取得が %s で止まった理由を示し、再試行できる",
  async (kind, advice) => {
    const invoke = vi
      .fn<Window["grove"]["invoke"]>()
      .mockResolvedValueOnce({ kind })
      .mockResolvedValueOnce({ kind: "status", context, containers: [] });
    vi.stubGlobal("grove", { invoke });
    render(
      <ComposeServices
        session="orders"
        worktree="/worktrees/orders"
        close={() => {}}
      />,
    );
    const user = userEvent.setup();
    const refresh = screen.getByRole("button", { name: "状態を取得" });
    await user.click(refresh);
    expect((await screen.findByRole("alert")).textContent).toMatch(advice);
    expect(screen.queryByRole("button", { name: /ログを表示/ })).toBeNull();
    await user.click(refresh);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain(
      "コンテナが見つかりません",
    );
  },
);

test("同一サービスの複数のコンテナを区別し、ログが空の場合と取得失敗を示す", async () => {
  const states = [
    ["created", "作成済み"],
    ["paused", "一時停止"],
    ["restarting", "再起動中"],
    ["dead", "異常終了"],
    ["removing", "削除中"],
    ["unknown", "unknown"],
  ];
  const containers = states.map(([state], index) => ({
    ...stoppedContainer,
    id: String(index + 1).repeat(64),
    name: "orders-worker-" + (index + 1),
    state,
  }));
  const logs = deferred<ComposeLogs>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({
      kind: "status",
      context,
      containers: [
        ...containers,
        { ...runningContainer, service: "web", name: "orders-web-1" },
        { ...stoppedContainer, project: "payments", name: "payments-worker-1" },
      ],
    })
    .mockReturnValueOnce(logs.promise)
    .mockRejectedValueOnce(Error("IPC unavailable"));
  vi.stubGlobal("grove", { invoke });
  render(
    <ComposeServices
      session="orders"
      worktree="/worktrees/orders"
      close={() => {}}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "状態を取得" }));
  const orders = within(
    screen.getByRole("region", { name: "プロジェクト orders" }),
  );
  const workers = within(
    orders.getByRole("region", { name: "サービス worker" }),
  );
  expect(
    workers
      .getAllByRole("listitem")
      .map((row, index) => [
        within(row).getByText(containers[index].name).textContent,
        within(row).getByText(states[index][1]).textContent,
      ]),
  ).toEqual(states.map(([, label], index) => [containers[index].name, label]));
  const payments = within(
    screen.getByRole("region", { name: "プロジェクト payments" }),
  );
  expect(
    payments.getByRole("button", { name: "payments-worker-1 のログを表示" }),
  ).toBeDefined();
  const first = workers.getByRole("button", {
    name: "orders-worker-1 のログを表示",
  });
  const second = workers.getByRole("button", {
    name: "orders-worker-2 のログを表示",
  });
  await user.click(first);
  await user.click(second);
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(() => logs.resolve({ kind: "logs", truncated: false, text: "" }));
  expect(screen.getByText("出力されたログはありません。")).toBeDefined();
  await user.click(second);
  expect(invoke).toHaveBeenLastCalledWith(
    "composeLogs",
    "orders",
    expect.any(String),
    {
      context,
      container: {
        id: "2".repeat(64),
        project: "orders",
        service: "worker",
        name: "orders-worker-2",
      },
    },
  );
  const report = within(
    screen.getByRole("region", { name: "orders-worker-2 の末尾ログ" }),
  );
  expect(report.getByRole("alert").textContent).toContain("コンテナのログ設定");
  expect(screen.queryByText("出力されたログはありません。")).toBeNull();
});

test("末尾ログの取得を中断してもコンテナ一覧を保持し、同じ一覧から再取得できる", async () => {
  const logs = deferred<ComposeLogs>();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce({
      kind: "status",
      context,
      containers: [runningContainer],
    })
    .mockReturnValueOnce(logs.promise)
    .mockRejectedValueOnce(Error("中断要求の応答が失われました"))
    .mockResolvedValueOnce({
      kind: "logs",
      truncated: false,
      text: "取得し直したログ",
    });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <ComposeServices
      session="orders"
      worktree="/worktrees/orders"
      close={() => {}}
    />,
  );
  await user.click(screen.getByRole("button", { name: "状態を取得" }));
  const logButton = screen.getByRole("button", {
    name: "orders-worker-1 のログを表示",
  });
  await user.click(logButton);
  const requestId = invoke.mock.calls[1][2];
  const logPanel = screen.getByRole("region", {
    name: "orders-worker-1 の末尾ログ",
  });
  await user.click(screen.getByRole("button", { name: "中断" }));
  expect(invoke).toHaveBeenLastCalledWith("composeCancel", "orders", requestId);
  expect(within(logPanel).getByRole("status").textContent).toBe(
    "ログを取得中…",
  );
  await act(() => logs.resolve({ kind: "cancelled" }));
  expect(within(logPanel).getByRole("status").textContent).toBe(
    "取得を中断しました。",
  );
  expect(within(logPanel).queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(logPanel);
  await user.click(logButton);
  expect(invoke.mock.lastCall?.[2]).not.toBe(requestId);
  expect(within(logPanel).getByText("取得し直したログ")).toBeDefined();
  expect(within(logPanel).queryByText(/ログの先頭を省略/)).toBeNull();
});
