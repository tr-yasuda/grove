// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { ComposeConfig } from "../../../src/modules/compose/api.ts";
import { deferred } from "../../../test/deferred.ts";
import { ComposeConfigPanel } from "./ComposeConfigPanel.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const loadButton = () => screen.getByRole("button", { name: "構成を取得" });
const configurationFiles = () =>
  screen.getByRole("textbox", { name: "設定ファイル（上から適用）" });

function openPanel(files = ["docker-compose.yml"]) {
  return render(
    <ComposeConfigPanel
      session="orders"
      worktree="/worktrees/orders"
      files={files}
      close={() => {}}
    />,
  );
}

test("ファイルとプロファイルを指定して取得し、結果の依存先とポートを確認する", async () => {
  const invoke = vi.fn().mockResolvedValue({
    kind: "config",
    project: "orders",
    services: [
      {
        name: "api",
        dependencies: ["db"],
        image: "alpine:fixture",
        ports: [
          { target: 80, published: "8400", host_ip: "::1", protocol: "tcp" },
          { target: 90, protocol: "udp" },
          {
            target: 443,
            host_ip: "127.0.0.1",
            published: "8443",
            protocol: "tcp",
          },
        ],
      },
    ],
  } satisfies ComposeConfig);
  vi.stubGlobal("grove", { invoke });
  openPanel();
  const user = userEvent.setup();
  expect((configurationFiles() as HTMLTextAreaElement).value).toBe(
    "docker-compose.yml",
  );
  fireEvent.change(configurationFiles(), {
    target: { value: "main.yaml\n local.yml\nlocal.yml" },
  });
  const profiles = screen.getByRole("textbox", {
    name: "プロファイル（空白またはカンマ区切り）",
  });
  fireEvent.change(profiles, { target: { value: "frontend, jobs tools" } });
  await user.click(loadButton());
  expect(invoke).toHaveBeenCalledWith(
    "composeConfig",
    "orders",
    expect.any(String),
    {
      files: ["main.yaml", " local.yml", "local.yml"],
      profiles: ["frontend", "jobs", "tools"],
    },
  );
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "プロジェクト orders" }),
  );
  expect(screen.getByText("db", { exact: true })).toBeDefined();
  expect(screen.getByText("[::1]:8400 → 80/tcp")).toBeDefined();
  expect(screen.getByText("127.0.0.1:8443 → 443/tcp")).toBeDefined();
  expect(screen.getByText("自動割り当て → 90/udp")).toBeDefined();
  fireEvent.change(profiles, { target: { value: "frontend" } });
  expect(
    screen.queryByRole("region", { name: "プロジェクト orders" }),
  ).toBeNull();
});

test("同じファイルの重複や CLI のオプションをプロファイルとして送らない", async () => {
  const invoke = vi.fn();
  vi.stubGlobal("grove", { invoke });
  openPanel();
  const user = userEvent.setup();
  fireEvent.change(configurationFiles(), {
    target: { value: "main.yaml\nmain.yaml" },
  });
  await user.click(loadButton());
  expect(screen.getByRole("alert")).toBeDefined();
  expect(invoke).not.toHaveBeenCalled();
  fireEvent.change(configurationFiles(), { target: { value: "main.yaml" } });
  fireEvent.change(screen.getByRole("textbox", { name: /プロファイル/ }), {
    target: { value: "--profile" },
  });
  await user.click(loadButton());
  expect(screen.getByRole("alert")).toBeDefined();
  expect(invoke).not.toHaveBeenCalled();
});

test("中断すると再試行でき、閉じる際には保留中の新しい要求だけを取り消す", async () => {
  const first = deferred<ComposeConfig>();
  const second = deferred<ComposeConfig>();
  const invoke = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(Error("cancel acknowledgement interrupted"))
    .mockReturnValueOnce(second.promise)
    .mockRejectedValueOnce(
      Error("window closed before cancellation acknowledgement"),
    );
  vi.stubGlobal("grove", { invoke });
  const panel = openPanel();
  const user = userEvent.setup();
  await user.click(loadButton());
  const request = invoke.mock.calls[0][2];
  expect(screen.getByRole("status").textContent).toBe("構成を取得中…");
  await user.click(loadButton());
  expect(invoke).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "中断" }));
  expect(invoke).toHaveBeenLastCalledWith("composeCancel", "orders", request);
  await act(() => first.resolve({ kind: "cancelled" }));
  expect(document.activeElement).toBe(loadButton());
  await user.click(loadButton());
  expect(invoke.mock.calls[2][2]).not.toBe(request);
  panel.unmount();
  expect(invoke).toHaveBeenLastCalledWith(
    "composeCancel",
    "orders",
    invoke.mock.calls[2][2],
  );
  await act(() =>
    second.resolve({ kind: "config", project: "orders", services: [] }),
  );
});

test.each([
  [{ kind: "configFile", path: "order.yaml" }, "order.yaml を読めません。"],
  [{ kind: "configTooLarge", path: "order.yaml" }, "128 KiB"],
  [{ kind: "invalidConfig", path: "order.yaml" }, "YAML 1.2"],
  [{ kind: "externalConfig", path: "order.yaml" }, "追加のファイル"],
  [{ kind: "configChanged", path: "order.yaml" }, "取得中に変わりました"],
  [{ kind: "worktree" }, "セッションを開き直してください。"],
  [{ kind: "dockerMissing" }, "Docker CLI が見つかりません。"],
  [{ kind: "timeout" }, "8秒以内に取得できませんでした。"],
  [{ kind: "busy" }, "別の取得が進行中です。"],
  [{ kind: "failed" }, "Compose プラグイン"],
] satisfies [ComposeConfig, string][])(
  "状況に応じてエラーと再試行の手掛かりを表示する $0.kind",
  async (result, message) => {
    vi.stubGlobal("grove", { invoke: vi.fn().mockResolvedValue(result) });
    openPanel();
    await userEvent.setup().click(loadButton());
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(loadButton().getAttribute("aria-disabled")).toBe("false");
  },
);

test("通信が途切れたあと再試行し、有効なサービスがなければ空の結果を案内する", async () => {
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("temporary IPC failure"))
    .mockResolvedValueOnce({ kind: "config", project: "orders", services: [] });
  vi.stubGlobal("grove", { invoke });
  openPanel();
  const user = userEvent.setup();
  await user.click(loadButton());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "構成を取得できませんでした。",
  );
  await user.click(loadButton());
  expect(screen.getByText("有効なサービスはありません。")).toBeDefined();
});

test("検出された設定ファイルがなければ compose.yaml を入力候補にする", () => {
  openPanel(["README.md"]);
  expect(configurationFiles()).toHaveProperty("value", "compose.yaml");
});
