import { errorWithMessage } from "../test/errorWithMessage.ts";
import { deferred } from "../test/deferred.ts";
import { testGitIdentity } from "../test/fixtures/gitIdentity.ts";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { beforeEach, expect, it, vi } from "vitest";
import { start } from "./desktop.ts";
import { DesktopOpenQueue } from "./platform/desktopOpen.ts";
import { VitePreviews } from "./modules/vitePreview/api.ts";
import { fileTextVersion } from "./modules/editor/location.ts";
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
  notice: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
  choose: vi.fn<() => number>(),
  handle: vi.fn(),
  exit: vi.fn(),
  startupError: vi.fn(),
  requestSingleInstanceLock: vi.fn(() => true),
  openDialog: vi.fn<() => { canceled: boolean; filePaths: string[] }>(),
  flush: vi.fn(),
  menu: vi.fn(),
  popup: vi.fn(),
  send: vi.fn(),
  maximize: vi.fn(),
  userData: vi.fn<() => string>(),
  load: vi.fn(),
  close: vi.fn(),
  quit: vi.fn(),
}));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  const display = { workArea: { x: 0, y: 0, width: 1440, height: 900 } };
  const app = Object.assign(new EventEmitter(), {
    whenReady: async () => {},
    exit: desktop.exit,
    requestSingleInstanceLock: desktop.requestSingleInstanceLock,
    getPath: desktop.userData,
    quit() {
      app.emit("quit");
      desktop.quit();
    },
  });
  return {
    app,
    session: {
      fromPartition: () => ({
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
      }),
    },
    screen: Object.assign(new EventEmitter(), {
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
    }),
    ipcMain: { handle: desktop.handle },
    dialog: {
      showMessageBox: desktop.notice,
      showMessageBoxSync: desktop.choose,
      showErrorBox: desktop.startupError,
      showOpenDialog: desktop.openDialog,
    },
    Menu: {
      buildFromTemplate(template: unknown) {
        desktop.menu(template);
        return { popup: desktop.popup };
      },
    },
    BrowserWindow: class extends EventEmitter {
      getNormalBounds = () => ({ x: -1250, y: 40, width: 1200, height: 700 });
      isMaximized = () => false;
      isMinimized = () => false;
      isFullScreen = () => false;
      setBounds = vi.fn();
      setMinimumSize = vi.fn();
      maximize = desktop.maximize;
      private destroyed = false;
      webContents = Object.assign(new EventEmitter(), {
        session: Object.assign(new EventEmitter(), {
          setPermissionRequestHandler: desktop.permissionRequest,
          setPermissionCheckHandler: desktop.permissionCheck,
          flushStorageData: desktop.flush,
        }),
        setWindowOpenHandler: vi.fn(),
        send: desktop.send,
      });
      isDestroyed() {
        return this.destroyed;
      }
      loadURL = desktop.load;
      close() {
        this.destroyed = true;
        desktop.close();
        this.emit("closed");
      }
    },
  };
});

beforeEach(async () => {
  const { app } = await import("electron");
  app.removeAllListeners();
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

it.each(["did-navigate", "render-process-gone"])(
  "%s で Angular の検索を中止し、同じ作業ツリーで保存を再開できる",
  async (event) => {
    const directory = mkdtempSync(join(tmpdir(), "grove-angular-renderer-"));
    const repository = join(directory, "repo");
    const source = "export class Receipt {}";
    mkdirSync(repository);
    writeFileSync(join(repository, "receipt.ts"), source);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "領収書のコンポーネント");
    vi.stubEnv("ADE_WORKTREES", join(directory, "trees"));
    desktop.userData.mockReturnValue(directory);
    desktop.choose.mockReset().mockReturnValue(0);
    desktop.quit.mockClear();
    const window = await start();
    const renderer = window.webContents;
    const frame = { url: desktop.load.mock.lastCall?.[0] };
    Object.assign(renderer, { mainFrame: frame });
    const dispatch = desktop.handle.mock.lastCall?.[1];
    const { id } = await dispatch(
      { senderFrame: frame },
      "create",
      repository,
      "領収書",
    );
    const requestId = crypto.randomUUID();
    const workerReady = deferred<void>();
    const send = vi
      .spyOn(Worker.prototype, "postMessage")
      .mockImplementationOnce(() => {
        workerReady.resolve();
      });
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    const search = dispatch(
      { senderFrame: frame },
      "angularRelatedFiles",
      id,
      "receipt.ts",
      fileTextVersion(source),
      requestId,
    );
    const rejected = vi.fn();
    void search.catch(rejected);
    try {
      await workerReady.promise;
      renderer.emit(event, {}, { reason: "crashed" });
      await vi.waitFor(() =>
        expect(rejected).toHaveBeenCalledWith(
          expect.objectContaining({ name: "AbortError" }),
        ),
      );
      expect(terminate).toHaveBeenCalledOnce();
      const saved = "export class EditedReceipt {}";
      await dispatch(
        { senderFrame: frame },
        "write",
        id,
        "receipt.ts",
        source,
        saved,
      );
      expect(
        await dispatch({ senderFrame: frame }, "read", id, "receipt.ts"),
      ).toBe(saved);
    } finally {
      dispatch(
        { senderFrame: frame },
        "cancelAngularRelatedFiles",
        id,
        requestId,
      );
      await search.catch(() => {});
      terminate.mockRestore();
      send.mockRestore();
      window.close();
      await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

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

it("確定前の入力がある画面を離れる際に戻る選択を尊重し、明示的に選んだ場合だけ画面を離れる", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-before-unload-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.choose.mockReset().mockReturnValueOnce(0).mockReturnValueOnce(1);
  const window = await start();
  try {
    const renderer: EventEmitter = window.webContents;
    const continueUnloading = vi.fn();
    renderer.emit("will-prevent-unload", { preventDefault: continueUnloading });
    expect(continueUnloading).not.toHaveBeenCalled();
    expect(desktop.choose).toHaveBeenLastCalledWith(
      window,
      expect.objectContaining({
        buttons: ["作業に戻る", "保存せずに離れる"],
        defaultId: 0,
        cancelId: 0,
      }),
    );
    renderer.emit("will-prevent-unload", { preventDefault: continueUnloading });
    expect(continueUnloading).toHaveBeenCalledOnce();
  } finally {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("右クリックでは選択中のテキストをコピーでき、編集可能な欄では編集操作を表示する", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-context-menu-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.menu.mockClear();
  desktop.popup.mockClear();
  const window = await start();
  try {
    const renderer: EventEmitter = window.webContents;
    renderer.emit("context-menu", {}, { isEditable: false, selectionText: "" });
    expect(desktop.menu).not.toHaveBeenCalled();
    renderer.emit(
      "context-menu",
      {},
      { isEditable: false, selectionText: "注文" },
    );
    expect(desktop.menu).toHaveBeenLastCalledWith([{ role: "copy" }]);
    renderer.emit("context-menu", {}, { isEditable: true, selectionText: "" });
    expect(desktop.menu).toHaveBeenLastCalledWith([
      { role: "undo" },
      { role: "redo" },
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "selectAll" },
    ]);
    expect(desktop.popup.mock.calls).toEqual([[{ window }], [{ window }]]);
  } finally {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("Git リポジトリを選ぶダイアログはウィンドウから開き、取り消したらパスを返さない", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-native-choose-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.openDialog
    .mockReset()
    .mockReturnValueOnce({ canceled: true, filePaths: [] })
    .mockReturnValueOnce({ canceled: false, filePaths: [directory] });
  const window = await start();
  try {
    const frame = { url: desktop.load.mock.lastCall?.[0] };
    Object.assign(window.webContents, { mainFrame: frame });
    const dispatch = desktop.handle.mock.lastCall?.[1];
    expect(() => dispatch({ senderFrame: { ...frame } }, "choose")).toThrow(
      errorWithMessage("無効なリクエストです。"),
    );
    expect(desktop.openDialog).not.toHaveBeenCalled();
    expect(await dispatch({ senderFrame: frame }, "choose")).toBeUndefined();
    expect(await dispatch({ senderFrame: frame }, "choose")).toBe(directory);
    expect(desktop.openDialog).toHaveBeenLastCalledWith(
      window,
      expect.objectContaining({
        title: "Git リポジトリを選択",
        properties: ["openDirectory"],
      }),
    );
    desktop.flush.mockClear();
    dispatch({ senderFrame: frame }, "flushDraftStorage");
    expect(desktop.flush).toHaveBeenCalledOnce();
    desktop.load.mockClear();
    await dispatch({ senderFrame: frame }, "reloadRenderer");
    expect(desktop.load).toHaveBeenCalledExactlyOnceWith(frame.url);
  } finally {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("JFR の記録選択を取り消しても作業を維持し、別形式のファイルでは分析を開始しない", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-jfr-picker-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  const { Store } = await import("./store.ts");
  const profile = join(directory, "grove.sqlite");
  const initial = new Store(profile);
  const id = crypto.randomUUID();
  try {
    initial.add({
      id,
      name: "注文",
      repo: "/repo",
      cwd: "/worktree",
      base: "base",
      state: "ready",
      archived: 0,
    });
  } finally {
    initial.db.close();
  }
  desktop.openDialog
    .mockReset()
    .mockReturnValueOnce({ canceled: true, filePaths: [] })
    .mockReturnValueOnce({
      canceled: false,
      filePaths: [join(directory, "not-jfr.txt")],
    });
  const window = await start();
  try {
    const frame = { url: desktop.load.mock.lastCall?.[0] };
    Object.assign(window.webContents, { mainFrame: frame });
    const dispatch = desktop.handle.mock.lastCall?.[1];
    dispatch({ senderFrame: frame }, "rename", id, "注文履歴");
    expect(desktop.send).toHaveBeenLastCalledWith(
      "event",
      id,
      undefined,
      undefined,
    );
    expect(
      await dispatch(
        { senderFrame: frame },
        "chooseJfr",
        id,
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "cancelled" });
    expect(
      await dispatch(
        { senderFrame: frame },
        "chooseJfr",
        id,
        crypto.randomUUID(),
      ),
    ).toEqual({ kind: "changed" });
    expect(desktop.openDialog).toHaveBeenLastCalledWith(
      window,
      expect.objectContaining({
        title: "JFR 記録を選択",
        properties: ["openFile"],
        filters: [{ name: "JFR", extensions: ["jfr"] }],
      }),
    );
    using read = new DatabaseSync(profile, { readOnly: true });
    expect(
      read.prepare("SELECT name,state FROM sessions WHERE id=?").get(id),
    ).toEqual({
      name: "注文履歴",
      state: "ready",
    });
  } finally {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("保存した最大化状態で起動し、終了処理を終えるまで二度目の終了要求を待たせる", async () => {
  const { app } = await import("electron");
  const { Service } = await import("./service.ts");
  const directory = mkdtempSync(join(tmpdir(), "grove-window-quit-"));
  writeFileSync(
    join(directory, "window.json"),
    JSON.stringify({ x: 10, y: 20, width: 1250, height: 750, maximized: true }),
  );
  desktop.userData.mockReturnValue(directory);
  desktop.close.mockClear();
  desktop.quit.mockClear();
  desktop.maximize.mockClear();
  const window = await start();
  const saving = deferred<void>();
  const shutdown = vi
    .spyOn(Service.prototype, "shutdown")
    .mockImplementationOnce(() => saving.promise);
  try {
    expect(desktop.maximize).toHaveBeenCalledOnce();
    const duringWindow = vi.fn();
    app.emit("before-quit", { preventDefault: duringWindow });
    expect(duringWindow).toHaveBeenCalledOnce();
    expect(desktop.close).toHaveBeenCalledOnce();
    const duringSave = vi.fn();
    app.emit("before-quit", { preventDefault: duringSave });
    expect(duringSave).toHaveBeenCalledOnce();
    expect(desktop.close).toHaveBeenCalledOnce();
    expect(desktop.quit).not.toHaveBeenCalled();
    saving.resolve();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    const finished = vi.fn();
    app.emit("before-quit", { preventDefault: finished });
    expect(finished).not.toHaveBeenCalled();
  } finally {
    saving.resolve();
    shutdown.mockRestore();
    if (!window.isDestroyed()) window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});

it("Java 終了を再確認して結果が出なければ利用者が終了を選ぶまでプロファイルを保持する", async () => {
  const { Service } = await import("./service.ts");
  const directory = mkdtempSync(join(tmpdir(), "grove-quit-java-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.choose.mockReset().mockReturnValueOnce(0).mockReturnValueOnce(1);
  const serviceExit = vi
    .spyOn(Service.prototype, "hasUnconfirmedJavaExit", "get")
    .mockReturnValue(true);
  const checking = deferred<void>();
  const retry = vi
    .spyOn(Service.prototype, "retryJavaRunCleanup")
    .mockReturnValue(checking.promise);
  const window = await start();
  try {
    window.close();
    await vi.waitFor(() => expect(retry).toHaveBeenCalledOnce());
    expect(desktop.choose).toHaveBeenLastCalledWith(
      expect.objectContaining({
        buttons: ["終了を再確認", "確認せずに終了"],
        defaultId: 0,
        cancelId: 0,
      }),
    );
    const profile = join(directory, "grove.lock.sqlite");
    expect(acquireProfile(profile)).toBeUndefined();
    expect(desktop.quit).not.toHaveBeenCalled();
    checking.resolve();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    expect(desktop.choose).toHaveBeenCalledTimes(2);
    expect(retry).toHaveBeenCalledOnce();
    const release = acquireProfile(profile);
    expect(release).toBeDefined();
    release?.();
  } finally {
    checking.resolve();
    serviceExit.mockRestore();
    retry.mockRestore();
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

it("Electron の単一インスタンスを取得しても、同じプロファイルを開いているプロセスがあれば後発だけが理由を示して終了する", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-second-window-"));
  const lock = join(directory, "grove.lock.sqlite");
  const release = acquireProfile(lock);
  try {
    expect(release).toBeDefined();
    desktop.userData.mockReturnValue(directory);
    desktop.load.mockClear();
    desktop.exit.mockClear();
    desktop.startupError.mockClear();
    await import("./main.ts");
    await vi.waitFor(() =>
      expect(desktop.exit).toHaveBeenCalledExactlyOnceWith(1),
    );
    expect(desktop.requestSingleInstanceLock).toHaveBeenCalledExactlyOnceWith(
      undefined,
    );
    expect(desktop.startupError).toHaveBeenCalledWith(
      "Grove を起動できませんでした",
      expect.stringContaining("別の Grove ウィンドウ"),
    );
    expect(desktop.load).not.toHaveBeenCalled();
    expect(acquireProfile(lock)).toBeUndefined();
  } finally {
    release?.();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("端末の要求は登録済みの作業ツリーに対応付け、棄却後に届いた要求だけを受け取る", async ({
  onTestFinished,
}) => {
  const directory = mkdtempSync(join(tmpdir(), "grove-desktop-open-"));
  const previousWorktrees = process.env.ADE_WORKTREES;
  onTestFinished(() => {
    if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
    else process.env.ADE_WORKTREES = previousWorktrees;
    rmSync(directory, { recursive: true, force: true });
  });
  const repository = join(directory, "repo");
  const filename = "receipt.txt";
  mkdirSync(repository);
  writeFileSync(join(repository, filename), "first\nsecond\n");
  for (const args of [
    ["init", "-q"],
    ["add", "."],
    [...testGitIdentity, "commit", "-qm", "領収書"],
  ])
    execFileSync("git", args, { cwd: repository });
  process.env.ADE_WORKTREES = join(directory, "trees");
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  const queue = new DesktopOpenQueue();
  const window = await start(queue);
  try {
    const frame = { url: desktop.load.mock.lastCall?.[0] };
    Object.assign(window.webContents, { mainFrame: frame });
    const dispatch = desktop.handle.mock.lastCall?.[1];
    const sender = { senderFrame: frame };
    const { id, cwd } = await dispatch(sender, "create", repository, "領収書");
    const request = { file: join(cwd, filename), line: 2, column: 1 };
    expect(queue.accept({ ...request, file: join(repository, filename) })).toBe(
      true,
    );
    expect(queue.accept(request)).toBe(true);
    expect(await dispatch(sender, "takeDesktopOpen")).toEqual({
      kind: "unavailable",
    });
    expect(await dispatch(sender, "takeDesktopOpen")).toEqual({
      kind: "location",
      location: { session: id, path: filename, line: 2, column: 1 },
    });

    expect(queue.accept(request)).toBe(true);
    expect(() =>
      dispatch({ senderFrame: { ...frame } }, "discardDesktopOpen"),
    ).toThrow(errorWithMessage("無効なリクエストです。"));
    expect(await dispatch(sender, "takeDesktopOpen")).toMatchObject({
      location: { session: id, line: 2 },
    });
    expect(queue.accept(request)).toBe(true);
    dispatch(sender, "discardDesktopOpen");
    expect(queue.accept({ ...request, line: 1 })).toBe(true);
    expect(await dispatch(sender, "takeDesktopOpen")).toEqual({
      kind: "location",
      location: { session: id, path: filename, line: 1, column: 1 },
    });
    expect(await dispatch(sender, "takeDesktopOpen")).toBeUndefined();
  } finally {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
  }
});

it("自分の画面で準備した PDF または Word 文書の保存が中断したときだけ再試行を案内する", async () => {
  const directory = mkdtempSync(join(tmpdir(), "grove-download-"));
  desktop.userData.mockReturnValue(directory);
  desktop.quit.mockClear();
  desktop.notice.mockClear();
  const window = await start();
  try {
    const source = window.webContents;
    const session: EventEmitter = source.session;
    function download(
      state: string,
      owner: unknown = source,
      url = "blob:pdf",
      type = "application/pdf",
    ) {
      const item = Object.assign(new EventEmitter(), {
        getURL: () => url,
        getMimeType: () => type,
      });
      session.emit("will-download", {}, item, owner);
      item.emit("done", {}, state);
    }
    download("completed");
    download("cancelled");
    download("interrupted", {});
    download("interrupted", source, "https://example.invalid/file.pdf");
    download("interrupted", source, "blob:text", "text/plain");
    expect(desktop.notice).not.toHaveBeenCalled();
    download("interrupted");
    expect(desktop.notice).toHaveBeenCalledExactlyOnceWith(
      window,
      expect.objectContaining({
        message: "PDF を保存できませんでした。",
        detail: expect.stringContaining("保存先"),
      }),
    );
    desktop.notice.mockClear();
    download(
      "interrupted",
      source,
      "blob:docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(desktop.notice).toHaveBeenCalledExactlyOnceWith(
      window,
      expect.objectContaining({
        message: "Word 文書を保存できませんでした。",
        detail: expect.stringContaining("保存先"),
      }),
    );
  } finally {
    window.close();
    await vi.waitFor(() => expect(desktop.quit).toHaveBeenCalledOnce());
    rmSync(directory, { recursive: true, force: true });
  }
});
