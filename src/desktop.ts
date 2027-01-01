import { folderComparison } from "./platform/folderComparison.ts";
import { selectedBinaryVersion } from "./platform/selectedBinary.ts";
import { logger } from "./platform/logger.ts";
import { createMarkdownPrinter } from "./platform/markdownPdf.ts";
import { macPath } from "./platform/macPath.ts";
import { pluginCatalog } from "./platform/pluginCatalog.ts";
import { nativeDialogText } from "./platform/nativeDialogText.ts";
import { dispatchDesktopRequest } from "./platform/desktopRequests.ts";
import { approveKubernetesRead } from "./platform/kubernetesApproval.ts";
import { DesktopOpenQueue } from "./platform/desktopOpen.ts";
import { acquireProfile } from "./persistence/lease.ts";
import { readTextMateBundle } from "./modules/textMate/bundle.ts";
import { Shells } from "./modules/terminal/shell.ts";
import { restoreWindow, trackWindow } from "./platform/windowBounds.ts";
import { app, BrowserWindow, ipcMain, dialog, Menu, screen } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { VitePreviews } from "./modules/vitePreview/api.ts";
import { createVitePreviewWindow } from "./platform/vitePreviewWindow.ts";
import { Service } from "./service.ts";

export async function start(desktopOpen = new DesktopOpenQueue()) {
  if (process.platform === "darwin")
    process.env.PATH = macPath(process.env.PATH, process.arch);
  const unlock = acquireProfile(
    join(app.getPath("userData"), "grove.lock.sqlite"),
  );
  if (!unlock)
    throw Error("このプロファイルは別の Grove ウィンドウで開いています。");
  app.once("quit", unlock);
  const windowFile = join(app.getPath("userData"), "window.json");
  const layout = restoreWindow(screen, windowFile);
  const win = new BrowserWindow({
    title: "Grove",
    ...layout.bounds,
    backgroundColor: "#101312",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  trackWindow(win, screen, windowFile);
  if (layout.maximized) win.maximize();
  const url = pathToFileURL(
    join(import.meta.dirname, "../dist/index.html"),
  ).href;
  const wc = win.webContents;
  let dialogText = nativeDialogText("ja");
  wc.on("will-prevent-unload", (e) => {
    if (
      dialog.showMessageBoxSync(win, {
        type: "warning",
        message: dialogText(
          "未保存の変更があります。最後の入力は下書きに残らない場合があります。",
        ),
        buttons: [dialogText("作業に戻る"), dialogText("保存せずに離れる")],
        defaultId: 0,
        cancelId: 0,
      }) === 1
    )
      e.preventDefault();
  });
  wc.on("context-menu", (_, p) => {
    if (!p.isEditable && !p.selectionText) return;
    Menu.buildFromTemplate(
      p.isEditable
        ? [
            { role: "undo" },
            { role: "redo" },
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
          ]
        : [{ role: "copy" }],
    ).popup({ window: win });
  });
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.session.setPermissionCheckHandler(() => false);
  wc.session.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  wc.session.on("will-download", (_event, item, source) => {
    const word =
      item.getMimeType() ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (
      source !== wc ||
      !item.getURL().startsWith("blob:") ||
      (!word && item.getMimeType() !== "application/pdf")
    )
      return;
    item.once("done", (_event, state) => {
      if (state !== "interrupted" || win.isDestroyed()) return;
      void dialog
        .showMessageBox(win, {
          type: "error",
          message: word
            ? dialogText("Word 文書を保存できませんでした。")
            : dialogText("PDF を保存できませんでした。"),
          detail: dialogText(
            "元の Markdown は変更していません。保存先と空き容量を確認してから、もう一度書き出してください。",
          ),
        })
        .catch(() =>
          logger.error("Markdown の書き出し失敗を通知できませんでした。"),
        );
    });
  });
  const send = (id: string, data?: string, drainToken?: string) => {
    if (!win.isDestroyed()) wc.send("event", id, data, drainToken);
  };
  const service = new Service(
    join(app.getPath("userData"), "grove.sqlite"),
    (id) => send(id),
    async () => {
      const choice = await dialog.showOpenDialog(win, {
        title: dialogText("JFR 記録を選択"),
        defaultPath: app.getPath("downloads"),
        buttonLabel: dialogText("選択"),
        properties: ["openFile"],
        filters: [{ name: "JFR", extensions: ["jfr"] }],
      });
      return choice.canceled ? undefined : choice.filePaths[0];
    },
    (approval, signal) =>
      approveKubernetesRead(win, dialogText, approval, signal),
  );
  const markdownPrinter = createMarkdownPrinter();
  const vitePreviews = new VitePreviews(service.store, createVitePreviewWindow);
  const folders = folderComparison(async (side) => {
    const selection = await dialog.showOpenDialog(win, {
      title: dialogText(
        side === "left"
          ? "比較する左のフォルダーを選択"
          : "比較する右のフォルダーを選択",
      ),
      buttonLabel: dialogText("選択"),
      properties: ["openDirectory"],
    });
    return selection.canceled ? undefined : selection.filePaths[0];
  });
  function resetRendererRequests() {
    folders.reset();
    markdownPrinter.cancel();
    vitePreviews.cancelAll();
    service.cancelGitHistoryReads();
    service.cancelJavaBinaryViews();
    service.cancelEditorScans();
    service.cancelEditorLintChecks();
    service.resetJavaRunRequests();
    service.tomcatWars.resetRequests();
    service.quarkusDev.resetRequests();
    service.cancelLombokSources();
    service.cancelJavaHttpChecks();
    service.cancelSpringKafkaTopics();
    service.cancelFxmlInspections();
    service.cancelJpaInspections();
    service.cancelJavaStructureChecks();
    service.cancelJavaCodePatternChecks();
    service.cancelKotlinChecks();
    service.cancelJfrAnalysis();
    service.cancelKubernetesReads();
    service.cancelPrettierFormats();
    service.cancelShfmtFormats();
    service.cancelNodeRuns();
    service.resetHttpRequests();
    void service.resetHttpMocks();
    service.resetReplacementPreview();
    service.resetCherryPickPreview();
    service.resetGradleConfirmation();
    service.resetFlywaySqlPreviews();
    service.cancelReviewCoverage();
    service.cancelComposeRequests();
    service.resetLanguageServers();
  }
  wc.on("did-navigate", resetRendererRequests);
  const terminals = new Shells(service.store, send);
  const handlers = {
    renderMarkdownPdf: markdownPrinter.render,
    ...service.api,
    takeDesktopOpen: () => desktopOpen.take(() => service.store.list()),
    discardDesktopOpen: () => desktopOpen.discardPending(),
    ...vitePreviews.api,
    ...folders.api,
    archive: (id: string, archived: boolean) => {
      if (archived && vitePreviews.busy(id))
        throw Error(dialogText("先に Vite プレビューを停止してください。"));
      vitePreviews.forgetApproval(id);
      service.api.archive(id, archived);
    },
    pluginCatalog,
    flushDraftStorage: () => wc.session.flushStorageData(),
    reloadRenderer: () => {
      service.quarkusDev.resetRequests();
      service.cancelKubernetesReads();
      service.resetGradleConfirmation();
      service.resetFlywaySqlPreviews();
      service.cancelReviewCoverage();
      service.resetCherryPickPreview();
      return win.loadURL(url);
    },
    setDialogLanguage: (locale: "en" | "ja") => {
      dialogText = nativeDialogText(locale);
    },
    choose: async () =>
      (
        await dialog.showOpenDialog(win, {
          title: dialogText("Git リポジトリを選択"),
          buttonLabel: dialogText("選択"),
          properties: ["openDirectory"],
        })
      ).filePaths[0],
    chooseTextMateBundle: async () => {
      const selection = await dialog.showOpenDialog(win, {
        title: dialogText("TextMate バンドルを選択"),
        defaultPath: app.getPath("downloads"),
        buttonLabel: dialogText("選択"),
        properties: ["openDirectory", "treatPackageAsDirectory"],
      });
      const path = selection.filePaths[0];
      if (!selection.canceled && path) return readTextMateBundle(path);
    },
    chooseSpringProjectParent: async () => {
      const selection = await dialog.showOpenDialog(win, {
        title: dialogText("Spring プロジェクトの親フォルダーを選択"),
        buttonLabel: dialogText("選択"),
        properties: ["openDirectory"],
      });
      const path = selection.filePaths[0];
      if (!selection.canceled && path)
        return service.springProjects.choose(path);
    },
    terminal: terminals.attach.bind(terminals),
    input: terminals.input.bind(terminals),
    terminalDrained: terminals.acknowledge.bind(terminals),
  };
  const pendingMutations = new Set<Promise<unknown>>();
  const springProjects = new Set<Promise<unknown>>();
  ipcMain.handle(
    "verify-selected-binary",
    (event, path: unknown, size: unknown) => {
      if (event.senderFrame !== wc.mainFrame || event.senderFrame.url !== url)
        return false;
      return selectedBinaryVersion(path, size);
    },
  );
  ipcMain.handle("grove", (event, key: unknown, ...args: unknown[]) => {
    if (event.senderFrame !== wc.mainFrame || event.senderFrame.url !== url)
      throw Error("無効なリクエストです。");
    const result = dispatchDesktopRequest(handlers, key, args);
    if (
      (key === "write" ||
        key === "createFlywaySql" ||
        key === "createSpringProject" ||
        key === "create" ||
        key === "compareJobs" ||
        key === "previewTaskRerun" ||
        key === "previewGradleDependencies" ||
        key === "previewGradleTask" ||
        key === "prepareGradleTestDebug" ||
        key === "forkSession" ||
        key === "applyCherryPick" ||
        key === "previewCherryPick" ||
        key === "recoverSession" ||
        key === "githubCreate" ||
        key === "githubExecute" ||
        key === "githubLocal" ||
        key === "reanchor" ||
        key === "createCandidates" ||
        key === "reviewCandidate" ||
        key === "stageConflict" ||
        key === "fileStagePreview" ||
        key === "fileStageApply" ||
        key === "fileStageLast" ||
        key === "fileStageUndoPreview" ||
        key === "fileStageUndo" ||
        key === "gitStagedCommit" ||
        key === "gitStagedCommitAcknowledge" ||
        key === "partialApply" ||
        key === "partialUndo" ||
        key === "previewTextReplacement" ||
        key === "previewSymbolRename" ||
        key === "previewJavaExternalization" ||
        key === "applyJavaExternalization" ||
        key === "applySymbolRename" ||
        key === "applyTextReplacement" ||
        key === "textReplacementStatus" ||
        key === "readTextReplacementBackup" ||
        key === "restoreTextReplacement" ||
        key === "compareWorktrees" ||
        key === "worktreeUsage" ||
        key === "inspect") &&
      result instanceof Promise
    ) {
      pendingMutations.add(result);
      if (key === "createSpringProject") springProjects.add(result);
      const release = () => {
        pendingMutations.delete(result);
        springProjects.delete(result);
      };
      void result.then(release, release);
    }
    return result;
  });
  const pendingWarning = () =>
    service.hasPendingOutcomes
      ? dialogText(
          "未保存の実行結果があります。終了すると保存を再試行できません。作業に戻り、実行結果を保存してください。",
        )
      : "";
  let confirmedCrashClose = false;
  let discardKnownOutcomes = false;
  const hasRunningTasks = () =>
    service.tasks.size > 0 ||
    service.hasJavaRuns ||
    service.tomcatWars.active ||
    service.quarkusDev.active ||
    service.hasActiveNodeRuns ||
    vitePreviews.active ||
    service.hasActiveReviewCoverage;
  win.on("close", (e) => {
    if (!confirmedCrashClose && springProjects.size) {
      e.preventDefault();
      dialog.showMessageBoxSync(win, {
        type: "info",
        message: dialogText(
          "Spring プロジェクトの作成結果を確認してから終了してください。",
        ),
      });
      return;
    }
    const running = hasRunningTasks();
    discardKnownOutcomes = !running && service.hasPendingOutcomes;
    if (
      !confirmedCrashClose &&
      (running || service.hasPendingOutcomes) &&
      dialog.showMessageBoxSync(win, {
        type: "warning",
        message: running
          ? dialogText("実行中のタスクを中断して終了しますか？")
          : dialogText("実行結果を保存せずに終了しますか？"),
        detail: pendingWarning(),
        buttons: [
          dialogText("作業に戻る"),
          running ? dialogText("中断して終了") : dialogText("保存せずに終了"),
        ],
        defaultId: 0,
        cancelId: 0,
      }) !== 1
    )
      e.preventDefault();
  });
  wc.on("render-process-gone", (_, details) => {
    resetRendererRequests();
    if (win.isDestroyed() || details.reason === "clean-exit") return;
    if (springProjects.size) {
      dialog.showMessageBoxSync(win, {
        type: "error",
        message: dialogText(
          "Spring プロジェクトを作成中です。画面を再読み込みして、作成結果を確認してください。",
        ),
        buttons: [dialogText("画面を再読み込み")],
      });
      void win.loadURL(url);
      return;
    }
    const running = hasRunningTasks();
    const choice = dialog.showMessageBoxSync(win, {
      type: "error",
      detail: pendingWarning(),
      message: running
        ? dialogText(
            "表示プロセスが終了しました。画面を再読み込みして、タスクの実行状態を確認してください。",
          )
        : dialogText("表示プロセスが終了しました。"),
      buttons: [
        dialogText("画面を再読み込み"),
        running ? dialogText("中断して終了") : dialogText("閉じる"),
      ],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) void win.loadURL(url);
    else {
      // The recovery prompt already confirmed interruption. A second dialog
      // could strand the user in a window whose renderer no longer exists.
      confirmedCrashClose = true;
      win.close();
    }
  });
  // Keep the profile lease until pending file operations and the final log commit finish.
  let draining = false;
  app.on("before-quit", (e) => {
    if (draining || !win.isDestroyed()) {
      e.preventDefault();
      if (!draining) win.close();
    }
  });
  app.on("window-all-closed", () => {});
  win.on("closed", () => {
    markdownPrinter.cancel();
    draining = true;
    void Promise.allSettled([
      terminals.close(),
      vitePreviews.shutdown(),
      service.shutdown(),
      ...pendingMutations,
    ]).then(async () => {
      const processExitChecks = [
        {
          pending: () => service.hasActiveNodeRuns,
          message:
            "スクリプトのプロセスグループが終了したか確認できませんでした。",
          retry: () => service.retryScriptRunShutdown(),
        },
        {
          pending: () => service.hasUnconfirmedJavaExit,
          message: "Java のプロセスグループが終了したか確認できませんでした。",
          retry: () => service.retryJavaRunCleanup(),
        },
        {
          pending: () => service.tomcatWars.hasUnconfirmedExit,
          message:
            "Tomcat のプロセスと一時ファイルが片付いたか確認できませんでした。",
          retry: () => service.tomcatWars.retryUnconfirmedExit(),
        },
        {
          pending: () => service.quarkusDev.hasUnconfirmedExit,
          message: "Quarkus の開発プロセスが終了したか確認できませんでした。",
          retry: () => service.quarkusDev.retryUnconfirmedExit(),
        },
        {
          pending: () => vitePreviews.hasUnconfirmedExit,
          message: "Vite のプロセスグループが終了したか確認できませんでした。",
          retry: () => vitePreviews.retryUnconfirmedExit(),
        },
      ] as const;
      for (const check of processExitChecks) {
        while (check.pending()) {
          const answer = dialog.showMessageBoxSync({
            type: "warning",
            message: dialogText(check.message),
            buttons: [dialogText("終了を再確認"), dialogText("確認せずに終了")],
            defaultId: 0,
            cancelId: 0,
          });
          if (answer === 1) break;
          await check.retry();
        }
      }
      // A cancellation may fail to commit only after the window has gone.
      // Keep the database and profile lease alive while recovery is possible.
      while (!discardKnownOutcomes && service.hasPendingOutcomes) {
        const answer = dialog.showMessageBoxSync({
          type: "warning",
          message: dialogText("終了処理中に実行結果を保存できませんでした。"),
          detail: dialogText(
            "保存先を確認してください。再試行してもエージェントへの依頼は繰り返しません。",
          ),
          buttons: [dialogText("保存を再試行"), dialogText("保存せずに終了")],
          defaultId: 0,
          cancelId: 0,
        });
        if (answer === 1) break;
        try {
          service.retryAfterShutdown();
        } catch {
          // Keep the failed transaction available for another explicit retry.
        }
      }
      service.store.db.close();
      draining = false;
      app.quit();
    });
  });
  await win.loadURL(url);
  return win;
}
