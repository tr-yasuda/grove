import { deferred } from "../test/deferred.ts";
import type { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { start } from "./desktop.ts";
import { VitePreviews } from "./modules/vitePreview/api.ts";
import { acquireProfile } from "./persistence/lease.ts";

const desktop = vi.hoisted(() => ({
  permissionCheck: vi.fn<(handler: () => boolean) => void>(),
  permissionRequest:
    vi.fn<
      (
        handler: (
          window: unknown,
          permission: string,
          answer: (allowed: boolean) => void,
        ) => void,
      ) => void
    >(),
  choose: vi.fn<() => number>(),
  handle: vi.fn(),
  userData: vi.fn<() => string>(),
  load: vi.fn(),
  close: vi.fn(),
  quit: vi.fn(),
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  const display = { workArea: { x: 0, y: 0, width: 1440, height: 900 } };
  const app = Object.assign(new EventEmitter(), {
    getPath: desktop.userData,
    quit() {
      app.emit("quit");
      desktop.quit();
    },
  });
  return {
    app,
    screen: Object.assign(new EventEmitter(), {
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
    }),
    ipcMain: { handle: desktop.handle },
    dialog: { showMessageBoxSync: desktop.choose },
    Menu: {},
    BrowserWindow: class extends EventEmitter {
      getNormalBounds = () => ({ x: -1250, y: 40, width: 1200, height: 700 });
      isMaximized = () => false;
      isMinimized = () => false;
      isFullScreen = () => false;
      setBounds = vi.fn();
      setMinimumSize = vi.fn();
      webContents = Object.assign(new EventEmitter(), {
        session: {
          setPermissionRequestHandler: desktop.permissionRequest,
          setPermissionCheckHandler: desktop.permissionCheck,
        },
        setWindowOpenHandler: vi.fn(),
      });
      isDestroyed() {
        return false;
      }
      loadURL = desktop.load;
      close() {
        desktop.close();
        this.emit("closed");
      }
    },
  };
});
it("クラッシュ後に同じ画面を再読み込みし、閉じる場合は処理の終了を待ってプロファイルを解放する", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-renderer-"));
  desktop.userData.mockReturnValue(directory);
  desktop.choose.mockReturnValueOnce(0).mockReturnValueOnce(1);
  const window = await start();
  try {
    const { screen } = await import("electron");
    const displays: EventEmitter = screen;
    displays.emit("display-removed");
    expect(window.setBounds).toHaveBeenCalledWith({
      x: 120,
      y: 100,
      width: 1200,
      height: 700,
    });
    const renderer: EventEmitter = window.webContents;
    renderer.emit("render-process-gone", {}, { reason: "clean-exit" });
    expect(desktop.choose).not.toHaveBeenCalled();
    renderer.emit("render-process-gone", {}, { reason: "crashed" });
    expect(desktop.load).toHaveBeenCalledTimes(2);
    expect(desktop.load.mock.calls[1]).toEqual(desktop.load.mock.calls[0]);
    expect(desktop.close).not.toHaveBeenCalled();
    renderer.emit("render-process-gone", {}, { reason: "oom" });
    expect(desktop.close).toHaveBeenCalledOnce();
    expect(displays.listenerCount("display-removed")).toBe(0);
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    const release = acquireProfile(join(directory, "grove.lock.sqlite"));
    expect(release).toBeDefined();
    release?.();
  } finally {
    if (!desktop.close.mock.calls.length) window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("完了した実行結果がメモリにしか残っていない場合は終了時に警告する", async () => {
  const { Service } = await import("./service.ts");
  const pending = vi
    .spyOn(Service.prototype, "hasPendingOutcomes", "get")
    .mockReturnValue(true);
  const directory = mkdtempSync(join(tmpdir(), "grove-pending-"));
  desktop.userData.mockReturnValue(directory);
  desktop.choose.mockReturnValueOnce(0);
  desktop.quit.mockClear();
  const window = await start();
  try {
    const preventDefault = vi.fn();
    window.emit("close", { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(desktop.choose).toHaveBeenLastCalledWith(
      window,
      expect.objectContaining({
        detail: expect.stringContaining("未保存の実行結果"),
        cancelId: 0,
      }),
    );
  } finally {
    pending.mockRestore();
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("画面を閉じた後に保存失敗が判明してもプロファイルのロックを保ち、設定言語で再試行を案内する", async () => {
  const { Service } = await import("./service.ts");
  const directory = mkdtempSync(join(tmpdir(), "grove-drain-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.choose.mockClear().mockReturnValueOnce(0).mockReturnValue(1);
  const window = await start();
  const renderer = window.webContents;
  Object.assign(renderer, {
    mainFrame: { url: desktop.load.mock.lastCall?.[0] },
  });
  const dispatch = desktop.handle.mock.lastCall?.[1];
  dispatch({ senderFrame: renderer.mainFrame }, "setDialogLanguage", "en");
  let unsaved = false;
  const pending = vi
    .spyOn(Service.prototype, "hasPendingOutcomes", "get")
    .mockImplementation(() => unsaved);
  const shutdown = vi
    .spyOn(Service.prototype, "shutdown")
    .mockImplementation(async () => {
      unsaved = true;
    });
  let locked = false;
  const retry = vi
    .spyOn(Service.prototype, "retryAfterShutdown")
    .mockImplementation(() => {
      unsaved = false;
      const release = acquireProfile(join(directory, "grove.lock.sqlite"));
      locked = !release;
      release?.();
    });
  try {
    window.emit("close", { preventDefault: vi.fn() });
    expect(desktop.choose).not.toHaveBeenCalled();
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    expect(desktop.choose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        buttons: ["Retry save", "Quit without saving"],
        cancelId: 0,
      }),
    );
    expect(retry).toHaveBeenCalledOnce();
    expect(locked).toBe(true);
  } finally {
    pending.mockRestore();
    shutdown.mockRestore();
    retry.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("レンダラーからのブラウザー権限の照会と要求をどちらも拒否する", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-permission-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.permissionCheck.mockClear();
  desktop.permissionRequest.mockClear();
  const window = await start();
  try {
    expect(desktop.permissionCheck).toHaveBeenCalledOnce();
    expect(desktop.permissionRequest).toHaveBeenCalledOnce();
    const [check] = desktop.permissionCheck.mock.calls[0];
    const [request] = desktop.permissionRequest.mock.calls[0];
    expect(check()).toBe(false);
    const answer = vi.fn();
    request(window.webContents, "media", answer);
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  } finally {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("作業ツリーの競合比較が完了するまで終了とプロファイルの解放を待つ", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-compare-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  const window = await start();
  const renderer = window.webContents;
  Object.assign(renderer, {
    mainFrame: { url: desktop.load.mock.lastCall?.[0] },
  });
  const requests = await import("./platform/desktopRequests.ts");
  const comparison = deferred<void>();
  const handler = vi
    .spyOn(requests, "dispatchDesktopRequest")
    .mockReturnValueOnce(comparison.promise);
  try {
    const dispatch = desktop.handle.mock.lastCall?.[1];
    const pending = dispatch(
      { senderFrame: renderer.mainFrame },
      "compareWorktrees",
      "left",
      "right",
    );
    window.close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(desktop.quit).not.toHaveBeenCalled();
    expect(
      acquireProfile(join(directory, "grove.lock.sqlite")),
    ).toBeUndefined();
    comparison.resolve();
    await pending;
  } finally {
    handler.mockRestore();
    comparison.resolve();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("Vite の終了を確認できないときはプロファイルを保って再確認を待つ", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-vite-shutdown-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.choose.mockClear().mockReturnValueOnce(0);
  const confirmation = deferred<void>();
  let unconfirmed = false;
  const pending = vi
    .spyOn(VitePreviews.prototype, "hasUnconfirmedExit", "get")
    .mockImplementation(() => unconfirmed);
  const shutdown = vi
    .spyOn(VitePreviews.prototype, "shutdown")
    .mockImplementation(async () => {
      unconfirmed = true;
    });
  const retry = vi
    .spyOn(VitePreviews.prototype, "retryUnconfirmedExit")
    .mockImplementation(async () => {
      await confirmation.promise;
      unconfirmed = false;
    });
  const window = await start();
  try {
    window.close();
    await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(desktop.choose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "Vite のプロセスグループが終了したか確認できませんでした。",
        buttons: ["終了を再確認", "確認せずに終了"],
        cancelId: 0,
      }),
    );
    expect(desktop.quit).not.toHaveBeenCalled();
    expect(
      acquireProfile(join(directory, "grove.lock.sqlite")),
    ).toBeUndefined();
  } finally {
    confirmation.resolve();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    pending.mockRestore();
    shutdown.mockRestore();
    retry.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("Vite の終了が未確認でも利用者が選んだ場合に終了する", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-vite-quit-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.choose.mockClear().mockReturnValueOnce(1);
  const pending = vi
    .spyOn(VitePreviews.prototype, "hasUnconfirmedExit", "get")
    .mockReturnValue(true);
  const retry = vi.spyOn(VitePreviews.prototype, "retryUnconfirmedExit");
  const window = await start();
  try {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    expect(desktop.choose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "Vite のプロセスグループが終了したか確認できませんでした。",
        buttons: ["終了を再確認", "確認せずに終了"],
        cancelId: 0,
      }),
    );
    expect(retry).not.toHaveBeenCalled();
    const release = acquireProfile(join(directory, "grove.lock.sqlite"));
    expect(release).toBeDefined();
    release?.();
  } finally {
    pending.mockRestore();
    retry.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});
