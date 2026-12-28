import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import type {
  createServer as createViteServer,
  loadConfigFromFile as loadViteConfig,
  resolveConfig as resolveViteConfig,
  InlineConfig,
  Plugin,
} from "vite";

import { recheckViteTarget, ViteTargetChanged } from "./target.ts";
import { javascriptPreviewSourceMap } from "./javascriptSourceMap.ts";
import { previewConnectionReceived } from "./socketHandoff.ts";

if (!process.send) process.exit(1);
process.once("disconnect", () => process.exit());

try {
  const [init]: unknown[] = await once(process, "message");
  if (
    !init ||
    typeof init !== "object" ||
    !("browserKey" in init) ||
    typeof init.browserKey !== "string" ||
    !("cwd" in init) ||
    typeof init.cwd !== "string" ||
    !isAbsolute(init.cwd) ||
    !("identity" in init) ||
    typeof init.identity !== "string" ||
    !("port" in init) ||
    typeof init.port !== "number" ||
    !Number.isInteger(init.port) ||
    init.port < 1 ||
    init.port > 65535
  )
    process.exit(1);
  const { browserKey, identity, port } = init;
  const origin = `http://127.0.0.1:${port}`;
  process.chdir(init.cwd);
  const cwd = process.cwd();
  process.env.PWD = cwd;
  const { vite } = recheckViteTarget(cwd, identity);
  const require = createRequire(vite);
  if (realpathSync(require.resolve("vite")) !== vite)
    throw new ViteTargetChanged();
  const {
    createServer: createVite,
    loadConfigFromFile,
    resolveConfig,
  } = require("vite") as {
    createServer: typeof createViteServer;
    loadConfigFromFile: typeof loadViteConfig;
    resolveConfig: typeof resolveViteConfig;
  };
  recheckViteTarget(cwd, identity);
  const file = await loadConfigFromFile(
    {
      command: "serve",
      mode: "development",
      isSsrBuild: false,
      isPreview: false,
    },
    undefined,
    cwd,
  );
  const config = file?.config ?? {};
  function projectRoot(value: string) {
    const root = realpathSync(resolve(cwd, value));
    const rootFromSession = relative(cwd, root);
    if (
      rootFromSession === ".." ||
      rootFromSession.startsWith(`..${sep}`) ||
      isAbsolute(rootFromSession)
    )
      throw Error("Vite のルートが作業ツリーの外にあります。");
    return root;
  }
  const upgrades = createServer();
  let resolvedPreview = false;
  const approvalBoundary: Plugin = {
    name: "grove-vite-preview-approval",
    enforce: "pre",
    config: {
      order: "pre",
      handler() {
        // Vite の restart() は設定解決とサーバー作成をやり直す。
        if (resolvedPreview)
          throw Error(
            "Vite の設定を反映するには、Grove で停止して起動し直してください。",
          );
        resolvedPreview = true;
      },
    },
  };
  const plugins = [
    approvalBoundary,
    javascriptPreviewSourceMap(cwd),
    config.plugins,
  ];
  const inlineConfig: InlineConfig = {
    ...config,
    plugins,
    configFile: false,
    logLevel: "silent",
    clearScreen: false,
    root: projectRoot(config.root ?? "."),
    server: {
      ...config.server,
      middlewareMode: true,
      host: "127.0.0.1",
      port,
      ws: { server: upgrades, clientPort: port },
      hmr: false,
      open: false,
      cors: false,
      https: undefined,
      proxy: undefined,
      fs: { ...config.server?.fs, strict: true, allow: [cwd] },
      forwardConsole: false,
    },
  };
  Object.defineProperty(inlineConfig, "plugins", {
    value: Object.freeze(plugins),
    writable: false,
    configurable: false,
  });
  const resolved = await resolveConfig(inlineConfig, "serve");
  Object.defineProperty(resolved, "inlineConfig", {
    value: inlineConfig,
    writable: false,
    configurable: false,
  });
  projectRoot(resolved.root);
  const { server } = resolved;
  if (
    server.host !== "127.0.0.1" ||
    server.middlewareMode !== true ||
    !server.ws ||
    server.ws.server !== upgrades ||
    server.ws.clientPort !== port ||
    server.ws.path ||
    server.ws.host ||
    server.ws.port ||
    server.ws.protocol ||
    server.hmr !== false ||
    server.https ||
    server.open ||
    server.cors ||
    server.forwardConsole?.enabled ||
    !server.fs.strict ||
    Object.keys(server.proxy ?? {}).length > 0
  )
    throw Error("Vite の設定がプレビューの通信制約を変更しました。");
  // configureServer は組込み proxy の登録やクライアントの設定確定より先に動く。
  Object.defineProperties(server, {
    proxy: { value: undefined, writable: false, configurable: false },
    hmr: { value: false, writable: false, configurable: false },
    ws: {
      value: Object.freeze(server.ws),
      writable: false,
      configurable: false,
    },
  });
  const preview = await createVite(resolved);
  function authorize(request: IncomingMessage) {
    if (request.headers["x-grove-preview-key"] !== browserKey) return false;
    delete request.headers["x-grove-preview-key"];
    for (let index = request.rawHeaders.length - 2; index >= 0; index -= 2) {
      if (request.rawHeaders[index]?.toLowerCase() === "x-grove-preview-key")
        request.rawHeaders.splice(index, 2);
    }
    return true;
  }
  const http = createServer((request, response) => {
    const url = URL.parse(request.url ?? "", origin);
    // Vite の開発用エンドポイントは OS のエディターを起動する。
    if (
      !authorize(request) ||
      url?.origin !== origin ||
      /(?:^|\/)__open-in-editor(?:[./]|$)/i.test(url.pathname)
    ) {
      response.writeHead(403).end();
      return;
    }
    preview.middlewares(request, response, (error?: unknown) => {
      if (response.headersSent) response.destroy();
      else response.writeHead(error ? 500 : 404).end();
    });
  });
  http.on("upgrade", (request, socket, head) => {
    const url = URL.parse(request.url ?? "", origin);
    if (
      !authorize(request) ||
      request.headers.origin !== origin ||
      request.headers["sec-websocket-protocol"] !== "vite-hmr" ||
      url?.origin !== origin ||
      url.pathname !== preview.config.base
    ) {
      socket.once("error", () => socket.destroy());
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    upgrades.emit("upgrade", request, socket, head);
  });
  process.on("message", (message, handle) => {
    if (message !== "preview-connection" || !(handle instanceof Socket)) return;
    http.emit("connection", handle);
    handle.resume();
    process.send?.({ kind: previewConnectionReceived });
  });
  process.send({
    kind: "ready",
    base: preview.config.base,
    root: projectRoot(preview.config.root),
  });
} catch (error) {
  if (error instanceof ViteTargetChanged) process.send({ kind: "changed" });
  else
    // Vite の設定やプラグインの例外には環境変数や入力本文が含まれうる。
    process.exit(1);
}
