import { withTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type {
  BaseWindow,
  MessageBoxOptions,
  MessageBoxSyncOptions,
  DownloadItem,
  Event,
} from "electron";
import { _electron } from "playwright";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const DOWNLOAD_TIMEOUT_MS = 40_000;
const project = resolve(import.meta.dirname, "..");
const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "grove-pdf-native-")));
const repository = join(scratch, "repo");
const profile = join(scratch, "profile");
const markdownName = "shipping.md";
const pdfName = "shipping.pdf";
const savedMarkdown = "# 保存済みの原稿\n";
const draftMarkdown =
  "# 出荷手順の下書き\n\n" +
  "梱包する前に商品番号と数量を確認します。\n\n".repeat(96) +
  "未保存の最終行";
process.env.ADE_WORKTREES = join(scratch, "worktrees");

try {
  mkdirSync(repository);
  mkdirSync(profile);
  writeFileSync(join(repository, markdownName), savedMarkdown);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(repository, "init", "-qb", "main", "--template=");
  git(repository, "add", ".");
  git(repository, ...testGitIdentity, "commit", "-qm", "初期状態");

  const service = new Service(join(profile, "grove.sqlite"), () => {});
  let worktree: string;
  try {
    ({ cwd: worktree } = await service.api.create(
      repository,
      "PDF の書き出し",
    ));
  } finally {
    await service.shutdown();
    service.store.db.close();
  }

  const app = await _electron.launch({
    executablePath,
    args: [project, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: project,
    chromiumSandbox: true,
    timeout: 15_000,
  });
  await withTestApp(app, async () => {
    // 未保存の試験原稿を破棄する。ウィンドウを先に破棄すると Grove と Playwright が二重に終了を要求する。
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBoxSync.bind(dialog);
      dialog.showMessageBoxSync = (
        windowOrOptions: BaseWindow | MessageBoxSyncOptions,
        options?: MessageBoxSyncOptions,
      ) => {
        if (options?.buttons?.[1] === "保存せずに離れる") return 1;
        if ("message" in windowOrOptions) return show(windowOrOptions);
        if (options) return show(windowOrOptions, options);
        return 0;
      };
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(8_000);
    await page
      .getByRole("region", { name: "セッション一覧" })
      .getByRole("button", { name: /^PDF の書き出し/ })
      .click();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByTitle(markdownName, { exact: true }).click();
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    await editor.getByText(savedMarkdown.trim(), { exact: true }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.insertText(draftMarkdown);
    await editor.getByText("未保存の最終行", { exact: true }).waitFor();
    const modified = page.locator(".gc-file-save-status").getByText(/^未保存/);
    await modified.waitFor();

    const originalWindows = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => window.id),
    );
    async function exportTo(
      savePath: string,
      state: "completed" | "interrupted",
      format: "PDF" | "Word" = "PDF",
    ) {
      const title = format + " に書き出す";
      const filename = format === "PDF" ? pdfName : "shipping.docx";
      await page
        .getByRole("button", { name: "このファイルの操作", exact: true })
        .press("Enter");
      await page
        .getByRole("searchbox", { name: "ファイルの操作を検索" })
        .fill(format);
      await page
        .getByRole("button", { name: title, exact: true })
        .press("Enter");
      const dialog = page.getByRole("dialog", { name: title });
      await dialog.getByText(filename, { exact: true }).waitFor();

      const download = await app.evaluateHandle(
        ({ session }, { savePath, timeoutMs }) => {
          const storage = session.defaultSession;
          return {
            completed: new Promise<{ filename?: string; state: string }>(
              (accept) => {
                const timer = setTimeout(() => {
                  storage.off("will-download", save);
                  accept({ state: "timeout" });
                }, timeoutMs);
                function save(_event: Event, item: DownloadItem) {
                  item.setSavePath(savePath);
                  const filename = item.getFilename();
                  item.once("done", (_event, state) => {
                    clearTimeout(timer);
                    accept({ filename, state });
                  });
                }
                storage.once("will-download", save);
              },
            ),
          };
        },
        { savePath, timeoutMs: DOWNLOAD_TIMEOUT_MS },
      );
      try {
        await dialog
          .getByRole("button", { name: "ダウンロード", exact: true })
          .press("Enter");
        assert.deepEqual(
          await download.evaluate(({ completed }) => completed),
          {
            filename,
            state,
          },
        );
      } finally {
        await download.dispose();
      }

      await dialog.waitFor({ state: "hidden" });
      assert(await modified.isVisible());
    }
    if (process.platform === "linux") {
      const blocked = join(scratch, "file");
      writeFileSync(blocked, "変更しない");
      const notice = await app.evaluateHandle(({ dialog }) => {
        const original = dialog.showMessageBox;
        const messages: string[] = [];
        dialog.showMessageBox = async (
          target: BaseWindow | MessageBoxOptions,
          options?: MessageBoxOptions,
        ) => {
          const prompt = options ?? ("message" in target ? target : undefined);
          if (prompt) messages.push(prompt.message);
          return { response: 0, checkboxChecked: false };
        };
        return {
          messages,
          restore: () => {
            dialog.showMessageBox = original;
          },
        };
      });
      try {
        await exportTo(join(blocked, pdfName), "interrupted");
        assert.deepEqual(await notice.evaluate(({ messages }) => messages), [
          "PDF を保存できませんでした。",
        ]);
        await exportTo(join(blocked, "shipping.docx"), "interrupted", "Word");
        assert.deepEqual(await notice.evaluate(({ messages }) => messages), [
          "PDF を保存できませんでした。",
          "Word 文書を保存できませんでした。",
        ]);
        assert.equal(readFileSync(blocked, "utf8"), "変更しない");
      } finally {
        await notice.evaluate(({ restore }) => restore());
        await notice.dispose();
      }
    }
    const wordPath = join(scratch, "shipping.docx");
    await exportTo(wordPath, "completed", "Word");
    assert.match(
      execFileSync("unzip", ["-p", wordPath, "word/document.xml"], {
        encoding: "utf8",
      }),
      /未保存の最終行/,
    );
    const savePath = join(scratch, pdfName);
    await exportTo(savePath, "completed");
    const pdf = readFileSync(savePath).toString("latin1");
    assert.match(pdf, /^%PDF-\d+\.\d+\b/);
    assert.match(pdf, /%%EOF\s*$/);
    // Chromium のページ辞書を数えると、1 行の保存済み原稿と長い下書きを区別できる。
    assert(
      [...pdf.matchAll(/\/Type\s*\/Page\b/g)].length > 1,
      "未保存の複数ページの原稿が PDF に含まれていません。",
    );
    assert.deepEqual(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) => window.id),
      ),
      originalWindows,
      "PDF の書き出しに使ったウィンドウが残っています。",
    );
    for (const directory of [repository, worktree]) {
      assert.equal(
        readFileSync(join(directory, markdownName), "utf8"),
        savedMarkdown,
      );
      assert.equal(git(directory, "status", "--porcelain"), "");
    }
    logger.info(
      "Electron で未保存の Markdown を Word と PDF に書き出してダウンロードする",
    );
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
