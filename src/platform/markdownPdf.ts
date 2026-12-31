import { randomUUID } from "node:crypto";
import { BrowserWindow, session } from "electron";

// Printing is interactive. Don't leave a hidden window running after Chromium
// stalls, or duplicate an unbounded PDF through the renderer IPC channel.
const printTimeoutMs = 30_000;
const maxPdfBytes = 32 * 1024 * 1024;
const scheme = "grove-print";
const policy =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function createMarkdownPrinter() {
  const storage = session.fromPartition("markdown-print", { cache: false });
  storage.setPermissionCheckHandler(() => false);
  storage.setPermissionRequestHandler((_contents, _permission, respond) =>
    respond(false),
  );
  let active: { url: string; cancel: () => void } | undefined;
  storage.webRequest.onBeforeRequest((request, respond) => {
    respond({
      cancel:
        !active ||
        request.resourceType !== "mainFrame" ||
        request.url !== active.url,
    });
  });
  async function render(html: string) {
    if (active) throw Error("PDF を作成中です。");
    const url = scheme + "://document/" + randomUUID();
    let win: BrowserWindow | undefined;
    let registered = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<never>((_, reject) => {
      const cancel = () => reject(Error("PDF の作成を中止しました。"));
      active = { url, cancel };
      timer = setTimeout(cancel, printTimeoutMs);
    });
    try {
      storage.protocol.handle(scheme, (request) => {
        if (request.url !== url || request.method !== "GET")
          return new Response(null, { status: 404 });
        return new Response(html, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": policy,
            "Cache-Control": "no-store",
          },
        });
      });
      registered = true;
      win = new BrowserWindow({
        show: false,
        webPreferences: {
          session: storage,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          javascript: false,
          devTools: false,
        },
      });
      const contents = win.webContents;
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-frame-navigate", (event) => event.preventDefault());
      contents.on("will-redirect", (event) => event.preventDefault());
      await Promise.race([win.loadURL(url), stopped]);
      const pdf = await Promise.race([
        contents.printToPDF({ pageSize: "A4", printBackground: true }),
        stopped,
      ]);
      if (!pdf.length || pdf.byteLength > maxPdfBytes)
        throw Error("PDF のサイズが不正です。");
      return pdf;
    } catch {
      throw Error("PDF を作成できませんでした。");
    } finally {
      clearTimeout(timer);
      active = undefined;
      if (win && !win.isDestroyed()) win.destroy();
      if (registered) storage.protocol.unhandle(scheme);
    }
  }
  return { render, cancel: () => active?.cancel() };
}
