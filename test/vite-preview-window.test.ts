import { afterEach, expect, it, vi } from "vitest";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { createVitePreviewWindow } from "../src/platform/vitePreviewWindow.ts";
import { browser } from "./fixtures/vitePreviewBrowser.ts";
import { vitePreviewException } from "./fixtures/vitePreviewException.ts";
import { deferred } from "./deferred.ts";

vi.mock("electron", async () =>
  (await import("./fixtures/vitePreviewBrowser.ts")).mockVitePreviewElectron(),
);

const endpoint = {
  origin: "http://127.0.0.1:41000",
  url: "http://127.0.0.1:41000/project/",
  browserKey: "preview-key",
  cwd: "/worktree",
  root: "/worktree/web",
};

function createPreview() {
  const observation = {
    page: vi.fn(),
    exception: vi.fn(),
    httpError: vi.fn(),
    closed: vi.fn(),
    rendererExited: vi.fn(),
  };
  return {
    preview: createVitePreviewWindow(endpoint, observation),
    observation,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

it("例外の scriptId で取得した配信本文から元のファイルと位置を求める", async () => {
  const { preview, observation } = createPreview();
  const fixture = vitePreviewException(`${endpoint.url}src/main.ts`);
  try {
    await preview.prepare();
    preview.show();
    const [debuggerEvents] = browser.debugger.mock.lastCall!;
    fixture.register(debuggerEvents);
    debuggerEvents.emit("message", {}, "Debugger.scriptParsed", {
      ...fixture.script,
      scriptId: "3",
    });
    debuggerEvents.emit(
      "message",
      {},
      "Runtime.exceptionThrown",
      fixture.exception,
    );
    expect(observation.exception).toHaveBeenCalledOnce();
    expect(browser.debugCommand).not.toHaveBeenCalledWith(
      "Debugger.getScriptSource",
      expect.anything(),
    );
    browser.debugCommand.mockResolvedValueOnce({
      scriptSource: fixture.scriptSource,
    });
    const source = preview.exceptionSource;
    expect(source).toBeDefined();
    await expect(source!.read()).resolves.toEqual({
      path: "web/src/main.ts",
      line: 2,
      column: 1,
      version: fileTextVersion(fixture.original),
    });
    expect(browser.debugCommand).toHaveBeenLastCalledWith(
      "Debugger.getScriptSource",
      { scriptId: "2" },
    );
  } finally {
    await preview.close();
  }
});

it.each([
  { label: "sourceURL で偽装された", hasSourceURL: true },
  { label: "ブラウザーが違う URL を記録した", embedderName: "" },
  { label: "別のコンテキストに属する", executionContextId: 2 },
  { label: "巨大な", length: 2 * 1024 * 1024 + 1 },
  {
    label: "外部マップを参照する",
    sourceMapURL: "https://example.invalid/code.map",
  },
])(
  "$label スクリプトでは件数だけ記録する",
  async ({ label: _label, ...fields }) => {
    const { preview, observation } = createPreview();
    const fixture = vitePreviewException(`${endpoint.url}src/main.ts`);
    try {
      await preview.prepare();
      preview.show();
      const [debuggerEvents] = browser.debugger.mock.lastCall!;
      fixture.register(debuggerEvents, fields);
      debuggerEvents.emit(
        "message",
        {},
        "Runtime.exceptionThrown",
        fixture.exception,
      );
      expect(observation.exception).toHaveBeenCalledOnce();
      expect(preview.exceptionSource).toBeUndefined();
      expect(browser.debugCommand).not.toHaveBeenCalledWith(
        "Debugger.getScriptSource",
        expect.anything(),
      );
    } finally {
      await preview.close();
    }
  },
);

it.each([
  "reload",
  "navigation",
  "contextRemoved",
  "cleared",
  "detached",
  "anotherException",
] as const)("本文を待つ間に例外の参照が失効する (%s)", async (event) => {
  const { preview } = createPreview();
  const fixture = vitePreviewException(`${endpoint.url}src/main.ts`);
  const reply = deferred<{ scriptSource: string }>();
  try {
    await preview.prepare();
    preview.show();
    const [debuggerEvents] = browser.debugger.mock.lastCall!;
    const [contents] = browser.contents.mock.lastCall!;
    fixture.register(debuggerEvents);
    debuggerEvents.emit(
      "message",
      {},
      "Runtime.exceptionThrown",
      fixture.exception,
    );
    browser.debugCommand.mockReturnValueOnce(reply.promise);
    const source = preview.exceptionSource!;
    const pending = source.read();
    switch (event) {
      case "reload":
        preview.reload();
        break;
      case "navigation":
        contents.emit("did-start-navigation", {
          isMainFrame: true,
          isSameDocument: false,
        });
        break;
      case "contextRemoved":
        debuggerEvents.emit(
          "message",
          {},
          "Runtime.executionContextDestroyed",
          { executionContextId: 1 },
        );
        break;
      case "cleared":
        debuggerEvents.emit("message", {}, "Runtime.executionContextsCleared");
        break;
      case "detached":
        debuggerEvents.emit("detach");
        break;
      case "anotherException":
        debuggerEvents.emit("message", {}, "Runtime.exceptionThrown");
        break;
    }
    reply.resolve({ scriptSource: fixture.scriptSource });
    await expect(pending).resolves.toBeUndefined();
    expect(preview.exceptionSource).toBeUndefined();
    await expect(source.read()).resolves.toBeUndefined();
    expect(
      browser.debugCommand.mock.calls.filter(
        ([method]) => method === "Debugger.getScriptSource",
      ),
    ).toHaveLength(1);
  } finally {
    await preview.close();
  }
});

it("ページのエラーを表示し、再読み込み後の成功で状態を戻せる", async () => {
  const { preview, observation } = createPreview();
  try {
    await preview.prepare();
    preview.show();
    const main = { url: endpoint.url, resourceType: "mainFrame", id: 1 };
    const [request] = browser.beforeRequest.mock.lastCall!;
    const [response] = browser.responseHeaders.mock.lastCall!;
    const [completed] = browser.completed.mock.lastCall!;
    const [contents] = browser.contents.mock.lastCall!;

    request(main, vi.fn());
    const failed = {
      ...main,
      statusCode: 503,
      responseHeaders: {
        "x-Dns-Prefetch-Control": ["on"],
        "Content-Type": ["text/html"],
      },
    };
    const reply = vi.fn();
    response(failed, reply);
    expect(reply).toHaveBeenCalledWith({
      responseHeaders: {
        "X-DNS-Prefetch-Control": ["off"],
        "Content-Type": ["text/html"],
      },
    });
    completed(failed);
    contents.emit("did-finish-load");
    expect(observation.httpError).toHaveBeenCalledWith(503);
    expect(observation.page).toHaveBeenLastCalledWith("failed");

    expect(preview.reload()).toBe(true);
    expect(browser.load).toHaveBeenLastCalledWith(endpoint.url);
    expect(browser.load).toHaveBeenCalledTimes(3);
    const retried = { ...main, id: 2 };
    request(retried, vi.fn());
    response({ ...retried, statusCode: 200 }, vi.fn());
    completed({ ...retried, statusCode: 200 });
    contents.emit(
      "did-fail-load",
      {},
      -2,
      "fixture subframe",
      endpoint.url,
      false,
    );
    contents.emit("did-finish-load");
    expect(observation.page).toHaveBeenLastCalledWith("shown");
    expect(observation.httpError).toHaveBeenCalledOnce();

    contents.emit(
      "did-fail-load",
      {},
      -3,
      "fixture aborted",
      endpoint.url,
      true,
    );
    expect(observation.page).toHaveBeenLastCalledWith("shown");
    contents.emit(
      "did-fail-load",
      {},
      -2,
      "fixture main frame",
      endpoint.url,
      true,
    );
    expect(observation.page).toHaveBeenLastCalledWith("failed");

    const clientUnload = { preventDefault: vi.fn() };
    contents.emit("will-prevent-unload", clientUnload);
    expect(clientUnload.preventDefault).not.toHaveBeenCalled();
    expect(observation.page).toHaveBeenLastCalledWith("failed");

    const [debuggerEvents] = browser.debugger.mock.lastCall!;
    debuggerEvents.emit("message", {}, "Runtime.consoleAPICalled");
    debuggerEvents.emit("message", {}, "Runtime.exceptionThrown");
    expect(observation.exception).toHaveBeenCalledOnce();
  } finally {
    await preview.close();
  }
});

it("プレビューの権限・ポップアップ・外部遷移・ダウンロードを拒み、再読み込みできる", async () => {
  const { preview, observation } = createPreview();
  try {
    const [permissionCheck] = browser.permissionCheck.mock.lastCall!;
    const [permissionRequest] = browser.permissionRequest.mock.lastCall!;
    const [devicePermission] = browser.devicePermission.mock.lastCall!;
    const [openWindow] = browser.windowOpen.mock.lastCall!;
    const permissionReply = vi.fn();
    permissionRequest({}, "geolocation", permissionReply);
    expect(permissionReply).toHaveBeenCalledWith(false);
    expect(permissionCheck()).toBe(false);
    expect(devicePermission()).toBe(false);
    expect(openWindow()).toEqual({ action: "deny" });

    await preview.prepare();
    expect(browser.setProxy).toHaveBeenCalledWith({
      mode: "fixed_servers",
      proxyRules: endpoint.origin,
      proxyBypassRules:
        "<-loopback>;http://127.0.0.1:41000;ws://127.0.0.1:41000",
    });
    preview.show();
    const [contents] = browser.contents.mock.lastCall!;
    const attach = { preventDefault: vi.fn() };
    contents.emit("will-attach-webview", attach);
    expect(attach.preventDefault).toHaveBeenCalledOnce();
    const redirect = {
      url: "https://example.invalid/",
      isMainFrame: true,
      preventDefault: vi.fn(),
    };
    contents.emit("will-redirect", redirect);
    expect(redirect.preventDefault).toHaveBeenCalledOnce();
    expect(observation.page).toHaveBeenLastCalledWith("failed");

    const [headers] = browser.beforeHeaders.mock.lastCall!;
    const [response] = browser.responseHeaders.mock.lastCall!;
    const handshake = {
      url: "ws://127.0.0.1:41000/project/",
      resourceType: "webSocket",
      id: 2,
    };
    const upgradeReply = vi.fn();
    headers({ ...handshake, requestHeaders: {} }, upgradeReply);
    expect(upgradeReply).toHaveBeenCalledWith({
      requestHeaders: { "X-Grove-Preview-Key": endpoint.browserKey },
    });
    response({ ...handshake, statusCode: 101 }, upgradeReply);
    expect(upgradeReply).toHaveBeenLastCalledWith({});
    const external = { ...handshake, url: "ws://example.invalid/" };
    headers({ ...external, requestHeaders: {} }, upgradeReply);
    response({ ...external, statusCode: 101 }, upgradeReply);
    expect(upgradeReply.mock.calls.slice(-2)).toEqual([
      [{ cancel: true }],
      [{ cancel: true }],
    ]);

    const [storage] = browser.storage.mock.lastCall!;
    const [request] = browser.beforeRequest.mock.lastCall!;
    request({ url: endpoint.url, resourceType: "mainFrame", id: 1 }, vi.fn());
    const download = { preventDefault: vi.fn() };
    storage.emit("will-download", download);
    expect(download.preventDefault).toHaveBeenCalledOnce();
    expect(observation.page).toHaveBeenLastCalledWith("failed");

    const unload = { preventDefault: vi.fn() };
    expect(preview.reload()).toBe(true);
    contents.emit("will-prevent-unload", unload);
    expect(unload.preventDefault).toHaveBeenCalledOnce();
    expect(browser.load).toHaveBeenLastCalledWith(endpoint.url);
  } finally {
    await preview.close();
  }
  expect(preview.reload()).toBe(false);
  expect(observation.closed).toHaveBeenCalledOnce();
  const [requestAfterClose] = browser.beforeRequest.mock.lastCall!;
  const blocked = vi.fn();
  requestAfterClose(
    { url: endpoint.url, resourceType: "mainFrame", id: 2 },
    blocked,
  );
  expect(blocked).toHaveBeenCalledWith({ cancel: true });
});
