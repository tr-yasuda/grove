// @vitest-environment jsdom
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { call } from "../ui/shared/bridge.ts";

const events = new EventEmitter();
const receive = vi.fn(
  async (...request: unknown[]): Promise<unknown> => request,
);
vi.mock("electron", () => ({
  webUtils: {
    getPathForFile: (file: File) =>
      file.name === "selected.bin" ? "/chosen.bin" : "",
  },
  contextBridge: {
    exposeInMainWorld: (name: string, api: Window["grove"]) =>
      vi.stubGlobal(name, api),
  },
  ipcRenderer: Object.assign(events, { invoke: receive }),
}));

afterEach(() => {
  events.removeAllListeners();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ["en", "en"],
  ["ja", "ja"],
  ["", "ja"],
])(
  "言語が「%s」のとき、読み込み時に一度だけダイアログの言語を伝える",
  async (lang, expected) => {
    await import("../src/preload.cts");
    document.documentElement.lang = lang;
    document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
    document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
    expect(receive.mock.calls).toEqual([
      ["grove", "setDialogLanguage", expected],
    ]);
  },
);

it("画面から要求と引数を渡し、購読を解除した画面には端末出力も受領キーも渡さない", async () => {
  await import("../src/preload.cts");
  document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
  receive.mockClear();
  const first = vi.fn();
  const second = vi.fn();
  const unsubscribe = window.grove.on(first);
  window.grove.on(second);
  events.emit("event", {}, "A", "出力", "1");
  unsubscribe();
  events.emit("event", {}, "B", "続き", "2");
  expect(first.mock.calls).toEqual([["A", "出力", "1"]]);
  expect(second.mock.calls).toEqual([
    ["A", "出力", "1"],
    ["B", "続き", "2"],
  ]);
  await call("terminalDrained", "A", "1");
  await window.grove.flushDraftStorage?.();
  await window.grove.reloadRenderer?.();
  expect(receive.mock.calls).toEqual([
    ["grove", "terminalDrained", "A", "1"],
    ["grove", "flushDraftStorage"],
    ["grove", "reloadRenderer"],
  ]);
});

it("端末からのファイル要求は引数を渡さず通知し、購読終了後は通知しない", async () => {
  await import("../src/preload.cts");
  const listener = vi.fn();
  const unsubscribe = window.grove.onDesktopOpen?.(listener);
  expect(unsubscribe).toBeTypeOf("function");
  events.emit("desktop-open", {}, "外部からの値");
  unsubscribe?.();
  events.emit("desktop-open");
  expect(listener.mock.calls).toEqual([[]]);
  await call("takeDesktopOpen");
  expect(receive.mock.calls).toEqual([["grove", "takeDesktopOpen"]]);
});

it("選んだファイルのパスは画面へ渡さず、ディスク上にないファイルは検査を要求しない", async () => {
  await import("../src/preload.cts");
  await expect(
    window.grove.selectedBinaryVersion?.(new File(["a"], "virtual")),
  ).resolves.toBeUndefined();
  expect(receive).not.toHaveBeenCalled();
  await expect(
    window.grove.selectedBinaryVersion?.(new File(["ab"], "selected.bin")),
  ).resolves.toBeUndefined();
  expect(receive).toHaveBeenCalledWith(
    "verify-selected-binary",
    "/chosen.bin",
    2,
  );
});
it("ファイルの版の照合にはメイン側が返した識別子だけを使う", async () => {
  await import("../src/preload.cts");
  receive.mockResolvedValueOnce("snapshot");
  await expect(
    window.grove.selectedBinaryVersion?.(new File(["ab"], "selected.bin")),
  ).resolves.toBe("snapshot");
});
