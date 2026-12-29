// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { KubernetesPodsPanel } from "./KubernetesPodsPanel.tsx";

const status = {
  kind: "success",
  value: {
    uid: "uid-1",
    phase: "Running",
    containers: [
      {
        name: "api",
        kind: "app",
        state: "running",
        ready: true,
        restartCount: 2,
      },
    ],
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("Pod の状態から直前ログの対象を選び、ログにある HTML を文字で表示する", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({
      kind: "success",
      value: { text: "<button>fixture</button>\n", limited: false },
    });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <KubernetesPodsPanel
      session="orders"
      sessionName="受注の調査"
      close={() => {}}
    />,
  );
  expect(invoke).not.toHaveBeenCalled();
  await user.type(
    screen.getByRole("textbox", { name: "API サーバー" }),
    "https://dev.invalid",
  );
  await user.type(screen.getByRole("textbox", { name: "Pod 名" }), "worker-1");
  await user.click(screen.getByRole("button", { name: "状態を取得" }));
  expect(await screen.findByText("Running")).toBeDefined();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "ログの種類" }),
    "previous",
  );
  await user.click(screen.getByRole("button", { name: "ログを取得" }));
  expect(invoke.mock.lastCall?.slice(0, 2)).toEqual([
    "kubernetesPodLogs",
    "orders",
  ]);
  expect(invoke.mock.lastCall?.at(-1)).toEqual({
    uid: "uid-1",
    container: "api",
    kind: "previous",
  });
  expect(await screen.findByText("<button>fixture</button>")).toBeDefined();
  expect(screen.queryByRole("button", { name: "fixture" })).toBeNull();
});

test("パネルを閉じると照会を取り消し、遅延応答は別のセッションに表示されない", async () => {
  const reply = deferred();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(reply.promise)
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  const panel = render(
    <KubernetesPodsPanel
      key="orders"
      session="orders"
      sessionName="受注"
      close={() => {}}
    />,
  );
  await user.type(
    screen.getByRole("textbox", { name: "API サーバー" }),
    "https://dev.invalid",
  );
  await user.type(screen.getByRole("textbox", { name: "Pod 名" }), "worker-1");
  await user.click(screen.getByRole("button", { name: "状態を取得" }));
  const request = invoke.mock.calls[0]?.[2];
  panel.rerender(
    <KubernetesPodsPanel
      key="ledger"
      session="ledger"
      sessionName="会計"
      close={() => {}}
    />,
  );
  expect(invoke).toHaveBeenLastCalledWith(
    "kubernetesCancel",
    "orders",
    request,
  );
  await act(() => reply.resolve(status));
  expect(screen.queryByText("Running")).toBeNull();
  expect(screen.getByRole("textbox", { name: "API サーバー" })).toHaveProperty(
    "value",
    "",
  );
});

test("コンテナを選び直し、空のログ、取得上限、Pod の入れ替わりを区別する", async () => {
  const twoContainers = {
    ...status,
    value: {
      ...status.value,
      containers: [
        ...status.value.containers,
        {
          name: "metrics",
          kind: "app",
          state: "waiting",
          ready: false,
          reason: "CrashLoopBackOff",
          restartCount: 3,
        },
        { name: "debugger", kind: "ephemeral", state: "unknown" },
      ],
    },
  };
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(twoContainers)
    .mockResolvedValueOnce({
      kind: "success",
      value: { text: "", limited: false },
    })
    .mockResolvedValueOnce({
      kind: "success",
      value: { text: "上限まで取得したログ", limited: true },
    })
    .mockResolvedValueOnce({ kind: "changed" });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <KubernetesPodsPanel
      session="orders"
      sessionName="受注"
      close={() => {}}
    />,
  );
  await user.type(
    screen.getByRole("textbox", { name: "API サーバー" }),
    "https://dev.invalid",
  );
  await user.type(screen.getByRole("textbox", { name: "Pod 名" }), "worker-1");
  await user.click(screen.getByRole("button", { name: "状態を取得" }));
  expect(await screen.findByText("CrashLoopBackOff")).toBeDefined();
  const read = screen.getByRole("button", { name: "ログを取得" });
  const container = screen.getByRole("combobox", { name: "コンテナ" });
  const kind = screen.getByRole("combobox", { name: "ログの種類" });
  await user.selectOptions(container, "metrics");
  await user.selectOptions(kind, "previous");
  await user.click(read);
  expect(await screen.findByText(/空のログ/)).toBeDefined();
  expect(invoke.mock.lastCall?.at(-1)).toEqual({
    uid: "uid-1",
    container: "metrics",
    kind: "previous",
  });
  await user.selectOptions(kind, "default");
  expect(screen.queryByText(/空のログ/)).toBeNull();
  await user.click(read);
  expect(await screen.findByText(/表示上限/)).toBeDefined();
  await user.click(read);
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "Pod またはコンテナが変わりました。状態を取得し直してください。",
  );
  expect(screen.queryByText(/上限まで取得/)).toBeNull();
  expect(screen.queryByRole("combobox", { name: "コンテナ" })).toBeNull();
});

test("取得を中断して再試行でき、API サーバーを変えると認証入力を消去する", async () => {
  const reply = deferred();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockReturnValueOnce(reply.promise)
    .mockRejectedValueOnce(Error("テスト用 IPC の中断エラー"))
    .mockRejectedValueOnce(Error("テスト用 IPC の失敗"))
    .mockResolvedValueOnce(status);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <KubernetesPodsPanel
      session="orders"
      sessionName="受注"
      close={() => {}}
    />,
  );
  const server = screen.getByRole("textbox", { name: "API サーバー" });
  await user.type(server, "https://dev.invalid");
  await user.type(screen.getByRole("textbox", { name: "Pod 名" }), "worker-1");
  await user.click(screen.getByText("認証と CA"));
  const token = screen.getByLabelText("Bearer トークン");
  const ca = screen.getByRole("textbox", { name: "CA 証明書（PEM）" });
  await user.type(token, "dummy");
  await user.type(ca, "fixture");
  const getStatus = screen.getByRole("button", { name: "状態を取得" });
  await user.click(getStatus);
  await user.click(getStatus);
  expect(invoke).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "中断" }));
  expect(invoke).toHaveBeenLastCalledWith(
    "kubernetesCancel",
    "orders",
    invoke.mock.calls[0]?.[2],
  );
  await act(() => reply.resolve({ kind: "cancelled" }));
  expect(await screen.findByText("取得を中断しました。")).toBeDefined();
  await user.click(getStatus);
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("読み取れませんでした"),
  );
  await user.clear(server);
  await user.type(server, "https://staging.invalid");
  expect(token).toHaveProperty("value", "");
  expect(ca).toHaveProperty("value", "");
  await user.click(getStatus);
  expect(await screen.findByText("Running")).toBeDefined();
  expect(invoke.mock.lastCall?.at(-1)).toMatchObject({
    server: "https://staging.invalid",
    token: "",
    ca: "",
  });
});

test("中断を押した後に成功応答が届いてもログを表示しない", async () => {
  const log = deferred();
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(status)
    .mockReturnValueOnce(log.promise)
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <KubernetesPodsPanel
      session="orders"
      sessionName="受注"
      close={() => {}}
    />,
  );
  await user.type(
    screen.getByRole("textbox", { name: "API サーバー" }),
    "https://dev.invalid",
  );
  await user.type(screen.getByRole("textbox", { name: "Pod 名" }), "worker-1");
  await user.click(screen.getByRole("button", { name: "状態を取得" }));
  await user.click(screen.getByRole("button", { name: "ログを取得" }));
  await user.click(screen.getByRole("button", { name: "中断" }));
  await act(() =>
    log.resolve({
      kind: "success",
      value: { text: "中断後の古い本文", limited: false },
    }),
  );
  expect(screen.queryByText("中断後の古い本文")).toBeNull();
  expect(screen.getByText("取得を中断しました。")).toBeDefined();
  expect(screen.getByRole("button", { name: "ログを取得" })).toHaveProperty(
    "disabled",
    false,
  );
});

test("名前空間と Pod 名の許容形式を入力欄で示し、不正な対象に通信しない", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValue({ kind: "http" });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <KubernetesPodsPanel
      session="orders"
      sessionName="受注"
      close={() => {}}
    />,
  );
  await user.type(
    screen.getByRole("textbox", { name: "API サーバー" }),
    "https://dev.invalid",
  );
  const namespace = screen.getByRole("textbox", { name: "名前空間" });
  const pod = screen.getByRole("textbox", { name: "Pod 名" });
  await user.clear(namespace);
  await user.type(namespace, "Payments");
  await user.type(pod, "receipts_7");
  const refresh = screen.getByRole("button", { name: "状態を取得" });
  await user.click(refresh);
  expect(screen.getByRole("alert").textContent).toMatch(/名前空間.*小文字/);
  expect(namespace.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(namespace);
  await user.clear(namespace);
  await user.type(namespace, "payments");
  await user.click(refresh);
  expect(screen.getByRole("alert").textContent).toMatch(/Pod 名.*ピリオド/);
  expect(document.activeElement).toBe(pod);
  expect(invoke).not.toHaveBeenCalled();
});

test("同じ接続で Pod 名を変えても接続情報を保ち、古い Pod の状態を消す", async () => {
  const invoke = vi
    .fn<Window["grove"]["invoke"]>()
    .mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ kind: "missing" });
  vi.stubGlobal("grove", { invoke });
  const user = userEvent.setup();
  render(
    <KubernetesPodsPanel
      session="orders"
      sessionName="受注"
      close={() => {}}
    />,
  );
  await user.type(
    screen.getByRole("textbox", { name: "API サーバー" }),
    "https://dev.invalid",
  );
  const pod = screen.getByRole("textbox", { name: "Pod 名" });
  await user.type(pod, "worker-1");
  await user.click(screen.getByText("認証と CA"));
  await user.type(screen.getByLabelText("Bearer トークン"), "fixture-token");
  await user.type(
    screen.getByRole("textbox", { name: "CA 証明書（PEM）" }),
    "fixture-ca",
  );
  const read = screen.getByRole("button", { name: "状態を取得" });
  await user.click(read);
  expect(await screen.findByText("default/worker-1")).toBeDefined();
  await user.clear(pod);
  await user.type(pod, "worker-2");
  expect(screen.queryByText("default/worker-1")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(1);
  await user.click(read);
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    "対象が見つかりません。名前空間と Pod 名を確認してください。",
  );
  expect(invoke.mock.lastCall?.at(-1)).toEqual({
    server: "https://dev.invalid",
    namespace: "default",
    pod: "worker-2",
    token: "fixture-token",
    ca: "fixture-ca",
  });
});
