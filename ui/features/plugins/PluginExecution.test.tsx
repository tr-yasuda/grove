// @vitest-environment jsdom
import { errorWithMessage } from "../../../test/errorWithMessage.ts";
import { MessageChannel, MessagePort } from "node:worker_threads";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Installed } from "./installation.ts";
import { PluginPreview } from "./PluginPreview.tsx";
import { PluginResult } from "./PluginResult.tsx";
import { checkStartup, execute } from "./runtime.ts";
import { markdown } from "./bundled.ts";

const entry: Installed = {
  plugin: {
    api: 1,
    id: "example.report",
    name: "帳票",
    version: "1.0.0",
    description: "作業結果を集計します",
    permissions: ["session"],
    commands: [{ id: "summary", title: "集計する" }],
    settings: [
      { id: "prefix", title: "見出し", initial: "既定の見出し" },
      { id: "unit", title: "集計単位", initial: "件" },
    ],
    source: "function activate(input) { return input.settings.prefix }",
    preview: [],
  },
  enabled: true,
  projects: {},
  settings: { prefix: "利用者の見出し", former: "旧版だけの設定" },
};
const ports: MessagePort[] = [];
const hasNativeSandbox = "sandbox" in HTMLIFrameElement.prototype;

beforeEach(() => {
  vi.stubGlobal("MessageChannel", MessageChannel);
  if (hasNativeSandbox) return;
  // jsdom does not expose HTMLIFrameElement.sandbox or load plugin.html.
  Object.defineProperty(HTMLIFrameElement.prototype, "sandbox", {
    configurable: true,
    get(this: HTMLIFrameElement) {
      return { add: (token: string) => this.setAttribute("sandbox", token) };
    },
  });
});

afterEach(() => {
  cleanup();
  for (const port of ports.splice(0)) port.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (!hasNativeSandbox)
    Reflect.deleteProperty(HTMLIFrameElement.prototype, "sandbox");
});

function openPluginFrame() {
  const frame = document.querySelector("iframe");
  if (!frame?.contentWindow) throw Error("プラグインの実行画面がありません。");
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe("./plugin.html");
  const post = vi
    .spyOn(frame.contentWindow, "postMessage")
    .mockImplementation(() => {});
  frame.dispatchEvent(new Event("load"));
  expect(post).toHaveBeenCalledTimes(1);
  const [request, origin, transfer] = post.mock.calls[0] as unknown[];
  expect(origin).toBe("*");
  if (!Array.isArray(transfer) || !(transfer[0] instanceof MessagePort))
    throw Error("プラグインへの返信口がありません。");
  const port = transfer[0];
  ports.push(port);
  return { request, frame, reply: (value: unknown) => port.postMessage(value) };
}

it("実行したコマンドには宣言済みの権限と設定だけを渡し、結果をプレーンテキストで表示する", async () => {
  const session = { name: "月次報告", state: "ready" };
  render(
    <PluginResult
      request={{
        entry,
        command: "summary",
        comparisonKey: "selected",
        context: {
          session,
          changes: [{ path: "exclude.ts", status: "modified" }],
          document: "プレビューしていない文書",
        },
      }}
    />,
  );
  expect(screen.getByRole("status").textContent).toBe("実行中…");
  const { frame, request, reply } = openPluginFrame();
  expect(request).toMatchObject({
    validate: false,
    source: entry.plugin.source,
  });
  expect(request).toHaveProperty("input", {
    command: "summary",
    settings: { prefix: "利用者の見出し", unit: "件" },
    session,
  });
  reply("<strong>月次報告</strong>");
  const text = await screen.findByText("<strong>月次報告</strong>");
  expect(text.querySelector("strong")).toBeNull();
  expect(frame.isConnected).toBe(false);
});

it("編集内容が変わったプレビューは古い実行を閉じ、現在の文書の結果だけを表示する", async () => {
  const preview: Installed = {
    ...entry,
    plugin: { ...entry.plugin, permissions: ["document"], preview: ["txt"] },
  };
  const view = render(<PluginPreview entry={preview} text="変更前" />);
  const former = openPluginFrame();
  expect(former.request).toHaveProperty("input.document", "変更前");
  view.rerender(<PluginPreview entry={preview} text="未保存の編集" />);
  expect(former.frame.isConnected).toBe(false);
  const current = openPluginFrame();
  expect(current.request).toHaveProperty("input.document", "未保存の編集");
  expect(current.request).not.toHaveProperty("input.session");
  former.reply("# 以前のプレビュー");
  current.reply("# 現在のプレビュー\n\n本文");
  await screen.findByRole("heading", { name: "現在のプレビュー" });
  expect(screen.queryByText("以前のプレビュー")).toBeNull();
  expect(current.frame.isConnected).toBe(false);
});

it.each([
  { received: null, message: /実行に失敗/ },
  { received: false, message: /出力が上限を超えました/ },
])(
  "不正な実行結果を受け取ったらエラーを返して実行画面を閉じる ($received)",
  async ({ received, message }) => {
    const result = execute(entry, "summary", {}, new AbortController().signal);
    const { frame, reply } = openPluginFrame();
    reply(received);
    await expect(result).rejects.toThrow(errorWithMessage(message));
    expect(frame.isConnected).toBe(false);
  },
);

it("起動確認に成功応答が届かなければ5秒で停止して実行画面を閉じる", async () => {
  vi.useFakeTimers();
  const check = checkStartup(entry.plugin, new AbortController().signal);
  const { frame, request } = openPluginFrame();
  expect(request).toEqual({ source: entry.plugin.source, validate: true });
  const failure = check.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(4999);
  expect(frame.isConnected).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(await failure).toMatchObject({ message: "制限時間を超えました。" });
  expect(frame.isConnected).toBe(false);
});

it.each([
  ["ok", undefined],
  ["unrecognized", "起動確認に失敗しました。"],
])(
  "起動確認は確認の応答 %s を受け取り、実行画面を片付ける",
  async (received, expected) => {
    const check = checkStartup(
      entry.plugin,
      new AbortController().signal,
    ).catch((error: Error) => error.message);
    const { frame, reply } = openPluginFrame();
    reply(received);
    expect(await check).toBe(expected);
    expect(frame.isConnected).toBe(false);
  },
);

it("追加した Markdown プレビューは文書全体を渡し、実行失敗を表示してから開き直せる", async () => {
  const installed = {
    ...entry,
    plugin: { ...markdown, id: "example.preview", name: "追加のプレビュー" },
    settings: {},
  };
  const view = render(
    <PluginPreview entry={installed} text="# 最新の仕様 📦" />,
  );
  const { request, frame, reply } = openPluginFrame();
  expect(request).toHaveProperty("input", {
    command: "preview",
    document: "# 最新の仕様 📦",
    settings: {},
  });
  expect(request).not.toHaveProperty("resultLimit");
  reply(null);
  expect(
    await screen.findByText("プラグインの実行に失敗しました。"),
  ).toBeDefined();
  expect(frame.isConnected).toBe(false);
  view.rerender(<PluginPreview entry={installed} text="# 次の仕様" />);
  openPluginFrame().reply("# 次の仕様");
  expect(
    await screen.findByRole("heading", { name: "次の仕様" }),
  ).toBeDefined();
  expect(screen.queryByText("プラグインの実行に失敗しました。")).toBeNull();
});
