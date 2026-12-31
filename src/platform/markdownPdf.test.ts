import { afterEach, expect, it, vi } from "vitest";
import { createMarkdownPrinter } from "./markdownPdf.ts";
import { deferred } from "../../test/deferred.ts";
const host = vi.hoisted(() => ({
  create: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
  load: vi.fn(),
  destroy: vi.fn(),
  print: vi.fn(),
  navigation: vi.fn(),
  permissions: vi.fn(),
  request: vi.fn(),
  check: vi.fn(),
  open: vi.fn(),
}));
vi.mock("electron", () => ({
  session: {
    fromPartition: () => ({
      protocol: { handle: host.register, unhandle: host.unregister },
      setPermissionRequestHandler: host.permissions,
      setPermissionCheckHandler: host.check,
      webRequest: { onBeforeRequest: host.request },
    }),
  },
  BrowserWindow: class {
    constructor(options: unknown) {
      host.create(options);
    }
    loadURL = host.load;
    destroy = host.destroy;
    isDestroyed = () => false;
    webContents = {
      printToPDF: host.print,
      setWindowOpenHandler: host.open,
      on: host.navigation,
    };
  },
}));
afterEach(() => {
  vi.resetAllMocks();
  vi.useRealTimers();
});
it("印刷する本文だけを読み込み、完了時にウィンドウとプロトコルを片付ける", async () => {
  const printer = createMarkdownPrinter();
  const pdf = Buffer.from("%PDF-1.7");
  host.print.mockResolvedValue(pdf);
  const data = await printer.render("<h1>印刷する原稿</h1>");
  expect(data).toEqual(pdf);
  expect(host.destroy).toHaveBeenCalledOnce();
  expect(host.unregister).toHaveBeenCalledOnce();
  expect(host.print).toHaveBeenCalledExactlyOnceWith({
    pageSize: "A4",
    printBackground: true,
  });
  expect(host.create).toHaveBeenCalledWith(
    expect.objectContaining({
      show: false,
      webPreferences: expect.objectContaining({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        javascript: false,
      }),
    }),
  );
});
it("印刷を待つ間に別の原稿を引き受けず、中止後に旧原稿の結果を返さない", async () => {
  const printer = createMarkdownPrinter();
  const first = deferred<Buffer>();
  host.print.mockReturnValueOnce(first.promise);
  const pending = printer.render("前の原稿");
  await vi.waitFor(() => expect(host.print).toHaveBeenCalledOnce());
  await expect(printer.render("別の原稿")).rejects.toThrow(
    "PDF を作成中です。",
  );
  printer.cancel();
  await expect(pending).rejects.toThrow("PDF を作成できませんでした。");
  first.resolve(Buffer.from("%PDF-old"));
  host.print.mockResolvedValueOnce(Buffer.from("%PDF-new"));
  expect(await printer.render("新原稿")).toEqual(Buffer.from("%PDF-new"));
  expect(host.destroy).toHaveBeenCalledTimes(2);
});
it("読み込みの失敗時も非表示ウィンドウを残さず、原稿を例外に含めない", async () => {
  const printer = createMarkdownPrinter();
  host.load.mockRejectedValueOnce(Error("印刷前の原稿"));
  await expect(printer.render("印刷前の原稿")).rejects.not.toThrow(
    "印刷前の原稿",
  );
  expect(host.destroy).toHaveBeenCalledOnce();
  expect(host.unregister).toHaveBeenCalledOnce();
});
it("変換が止まったときは制限時間で後片付けをして次の原稿を受け付ける", async () => {
  vi.useFakeTimers();
  const printer = createMarkdownPrinter();
  host.load.mockReturnValueOnce(new Promise<void>(() => {}));
  const pending = printer.render("応答のない原稿");
  vi.advanceTimersByTime(30_000);
  await expect(pending).rejects.toThrow("PDF を作成できませんでした。");
  expect(host.destroy).toHaveBeenCalledOnce();
  host.print.mockResolvedValueOnce(Buffer.from("%PDF-1.7"));
  expect(await printer.render("次")).toEqual(Buffer.from("%PDF-1.7"));
});
it.each([0, 32 * 1024 * 1024 + 1])(
  "印刷結果が%dバイトの場合は返さない",
  async (size) => {
    const printer = createMarkdownPrinter();
    host.print.mockResolvedValueOnce(Buffer.alloc(size));
    await expect(
      printer.render("原稿").then((bytes) => bytes.length),
    ).rejects.toThrow("PDF を作成できませんでした。");
    expect(host.destroy).toHaveBeenCalledOnce();
  },
);

it("印刷用の原稿だけを一度の処理に限定し、完了後は同じ URL を読み込めない", async () => {
  const printer = createMarkdownPrinter();
  const loading = deferred<void>();
  host.load.mockReturnValueOnce(loading.promise);
  host.print.mockResolvedValueOnce(Buffer.from("%PDF"));
  const pending = printer.render("<p>原稿</p>");
  const url = host.load.mock.calls[0][0];
  const handle = host.register.mock.calls[0][1];
  const response: Response = handle(new Request(url));
  expect(await response.text()).toBe("<p>原稿</p>");
  expect(response.headers.get("Content-Security-Policy")).toContain(
    "default-src 'none'",
  );
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(handle(new Request(url, { method: "POST" })).status).toBe(404);
  expect(handle(new Request(url + "-other")).status).toBe(404);
  const send = vi.fn();
  const before = host.request.mock.calls[0][0];
  before({ resourceType: "mainFrame", url }, send);
  expect(send).toHaveBeenLastCalledWith({ cancel: false });
  before({ resourceType: "image", url }, send);
  expect(send).toHaveBeenLastCalledWith({ cancel: true });
  before({ resourceType: "mainFrame", url: "https://example.invalid/" }, send);
  expect(send).toHaveBeenLastCalledWith({ cancel: true });
  expect(host.check.mock.calls[0][0]()).toBe(false);
  host.permissions.mock.calls[0][0](null, "notifications", send);
  expect(send).toHaveBeenLastCalledWith(false);
  expect(host.open.mock.calls[0][0]()).toEqual({ action: "deny" });
  for (const event of ["will-frame-navigate", "will-redirect"]) {
    const preventDefault = vi.fn();
    host.navigation.mock.calls.find(([name]) => name === event)?.[1]({
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledOnce();
  }
  loading.resolve();
  await pending;
  before({ resourceType: "mainFrame", url }, send);
  expect(send).toHaveBeenLastCalledWith({ cancel: true });
});
