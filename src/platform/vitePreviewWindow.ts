import { randomUUID } from "node:crypto";
import { BrowserWindow, session, type Session } from "electron";
import { observeVitePreviewExceptions } from "./vitePreviewExceptions.ts";

type PreviewObservation = {
  page: (status: "loading" | "shown" | "failed") => void;
  exception: () => void;
  httpError: (status: number) => void;
  closed: () => void;
  rendererExited: () => void;
};

const cleanedPreviewSessions: Session[] = [];
const NAVIGATION_ABORTED = -3;
const MAX_DEBUGGER_COLLECTED_SCRIPT_BYTES = 8 * 1024 * 1024;

export function createVitePreviewWindow(
  endpoint: {
    origin: string;
    url: string;
    browserKey: string;
    cwd: string;
    root: string;
  },
  observation: PreviewObservation,
) {
  const storage =
    cleanedPreviewSessions.pop() ??
    session.fromPartition(`vite-preview-${randomUUID()}`, { cache: false });
  let allowed = false;
  let mainRequest: number | undefined;
  let mainResponseFailed = false;
  let mainLoading = false;
  let groveRequestedUnload = false;
  let preparation: Promise<void> | undefined;
  const wsOrigin = endpoint.origin.replace(/^http:/, "ws:");

  function allows(url: string, websocket = false) {
    const parsed = URL.parse(url);
    return (
      allowed &&
      parsed?.protocol === (websocket ? "ws:" : "http:") &&
      parsed.origin === (websocket ? wsOrigin : endpoint.origin) &&
      !parsed.username &&
      !parsed.password
    );
  }

  storage.setPermissionCheckHandler(() => false);
  storage.setPermissionRequestHandler((_contents, _permission, reply) =>
    reply(false),
  );
  storage.setDevicePermissionHandler(() => false);
  function denyDownload(event: Electron.Event) {
    event.preventDefault();
    if (mainLoading) {
      mainLoading = false;
      mainResponseFailed = true;
      observation.page("failed");
    }
  }
  storage.on("will-download", denyDownload);
  storage.webRequest.onBeforeRequest((request, reply) => {
    const accepted = allows(request.url, request.resourceType === "webSocket");
    if (accepted && request.resourceType === "mainFrame") {
      mainRequest = request.id;
      mainLoading = true;
      mainResponseFailed = false;
      observation.page("loading");
    }
    reply({ cancel: !accepted });
  });
  storage.webRequest.onBeforeSendHeaders((request, reply) => {
    if (!allows(request.url, request.resourceType === "webSocket")) {
      reply({ cancel: true });
      return;
    }
    reply({
      requestHeaders: {
        ...request.requestHeaders,
        "X-Grove-Preview-Key": endpoint.browserKey,
      },
    });
  });
  storage.webRequest.onHeadersReceived((request, reply) => {
    if (!allows(request.url, request.resourceType === "webSocket")) {
      reply({ cancel: true });
      return;
    }
    if (request.resourceType === "webSocket") {
      reply({});
      return;
    }
    if (request.id === mainRequest && request.statusCode >= 400) {
      mainResponseFailed = true;
      observation.page("failed");
    }
    const headers = request.responseHeaders ?? {};
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "x-dns-prefetch-control") delete headers[name];
    }
    reply({
      responseHeaders: { ...headers, "X-DNS-Prefetch-Control": ["off"] },
    });
  });
  storage.webRequest.onCompleted(({ statusCode, url, resourceType }) => {
    if (
      allows(url, resourceType === "webSocket") &&
      statusCode >= 400 &&
      statusCode <= 599
    )
      observation.httpError(statusCode);
  });

  const window = new BrowserWindow({
    title: "Vite Preview — Grove",
    width: 900,
    height: 650,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      session: storage,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      devTools: false,
    },
  });
  window.setMenu(null);
  window.on("page-title-updated", (event) => event.preventDefault());
  const contents = window.webContents;
  const exceptions = observeVitePreviewExceptions(
    contents.debugger,
    endpoint,
    observation.exception,
  );
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
  function restrictNavigation(
    event: Electron.Event & { url: string; isMainFrame: boolean },
  ) {
    if (allows(event.url)) return;
    event.preventDefault();
    if (allowed && event.isMainFrame) {
      mainResponseFailed = true;
      observation.page("failed");
    }
  }
  contents.on("will-frame-navigate", restrictNavigation);
  contents.on("will-redirect", restrictNavigation);
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) exceptions.clear();
  });
  contents.on("did-finish-load", () => {
    groveRequestedUnload = false;
    mainLoading = false;
    observation.page(mainResponseFailed ? "failed" : "shown");
  });
  contents.on(
    "did-fail-load",
    (_event, code, _description, _url, mainFrame) => {
      if (!mainFrame) return;
      groveRequestedUnload = false;
      mainLoading = false;
      if (code !== NAVIGATION_ABORTED) mainResponseFailed = true;
      observation.page(mainResponseFailed ? "failed" : "shown");
    },
  );
  contents.on("render-process-gone", () => observation.rendererExited());
  window.on("close", () => {
    groveRequestedUnload = true;
  });
  contents.on("will-prevent-unload", (event) => {
    // プレビュー内の beforeunload は Grove からの再読み込みと終了を阻止しない。
    if (groveRequestedUnload) {
      groveRequestedUnload = false;
      event.preventDefault();
    } else observation.page(mainResponseFailed ? "failed" : "shown");
  });
  window.on("closed", () => {
    allowed = false;
    exceptions.clear();
    observation.closed();
  });

  async function prepare() {
    // Chromium の通常の要求は webRequest で制限する。違う HTTP 接続先への
    // プロキシ経由の通信にも、このプレビューのローカルポートだけを使う。
    await storage.setProxy({
      mode: "fixed_servers",
      proxyRules: endpoint.origin,
      proxyBypassRules: `<-loopback>;${endpoint.origin};${wsOrigin}`,
    });
    if (window.isDestroyed()) return;
    // Runtime.enable はまだナビゲーションしていないターゲットでは応答を待つ。
    await window.loadURL("about:blank");
    if (window.isDestroyed()) return;
    contents.debugger.attach("1.3");
    contents.debugger.on("detach", exceptions.clear);
    contents.debugger.on("message", (_event, method, params, sessionId) => {
      if (allowed && !sessionId) exceptions.message(method, params);
    });
    await contents.debugger.sendCommand("Runtime.enable");
    await contents.debugger.sendCommand("Debugger.enable", {
      maxScriptsCacheSize: MAX_DEBUGGER_COLLECTED_SCRIPT_BYTES,
    });
    await contents.debugger.sendCommand("Debugger.setSkipAllPauses", {
      skip: true,
    });
  }

  return {
    prepare() {
      preparation ??= prepare();
      return preparation;
    },
    show() {
      allowed = true;
      window.show();
      void window.loadURL(endpoint.url).catch(() => undefined);
    },
    reload() {
      if (!allowed || window.isDestroyed()) return false;
      exceptions.clear();
      groveRequestedUnload = true;
      observation.page("loading");
      if (!mainResponseFailed && allows(contents.getURL()))
        contents.reloadIgnoringCache();
      else void window.loadURL(endpoint.url).catch(() => undefined);
      window.focus();
      return true;
    },
    get exceptionSource() {
      return exceptions.current?.source;
    },
    get hasCurrentException() {
      return exceptions.current !== undefined;
    },
    async close() {
      allowed = false;
      if (!window.isDestroyed()) window.destroy();
      storage.webRequest.onBeforeRequest((_request, reply) =>
        reply({ cancel: true }),
      );
      storage.webRequest.onBeforeSendHeaders(null);
      storage.webRequest.onHeadersReceived(null);
      storage.webRequest.onCompleted(null);
      storage.off("will-download", denyDownload);
      await preparation?.catch(() => undefined);
      await storage.closeAllConnections();
      await storage.clearData();
      await storage.clearAuthCache();
      // Electron はアプリ終了まで partition を保持する。開いている
      // プレビューの数に応じて使い回し、閉じた文書の状態は引き継がない。
      cleanedPreviewSessions.push(storage);
    },
  };
}
