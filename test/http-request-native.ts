import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { DownloadItem, Event } from "electron";
import {
  _electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright";
import { JAVA_PROCESS_TIMEOUT_MS } from "../src/modules/java/java.ts";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const STARTUP_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 15_000;
const PAGE_ACTION_TIMEOUT_MS = 5_000;
const SOCKET_EVENT_TIMEOUT_MS = 3_000;
const NAVIGATION_TIMEOUT_MS = 3_000;
const root = resolve(import.meta.dirname, "..");
const locale = process.env.GROVE_COPY_LOCALE === "en" ? "en" : "ja";
const label = (japanese: string, english: string) =>
  locale === "ja" ? japanese : english;
const screenshots = process.env.GROVE_COPY_SCREENSHOTS;
const copyHint = label(
  "選択したテキストを Ctrl/Cmd+C でコピーできます。",
  "Press Ctrl/Cmd+C to copy selected text.",
);
const httpRequest = label("HTTP リクエスト", "HTTP request");
const localMock = label("ローカル API モック", "Local API mock");
const openApiOperations = label("OpenAPI の操作", "OpenAPI operations");
const backupPath = "ledger.txt";
const originalBackup =
  "\ufeff# 請求台帳\r\n" +
  "2026 年の請求明細\r\n".repeat(850) +
  "rate = OLD_RATE\r\n" +
  "末尾の備考 🧾\r\n";
const expectedBackupText =
  "\ufeff# 請求台帳\n" +
  "2026 年の請求明細\n".repeat(850) +
  "rate = OLD_RATE\n" +
  "末尾の備考 🧾\n";

const javaFixtures = {
  "src/main/java/example/Messages.java": `package example;
import java.util.ResourceBundle;
class Messages {
  private static final ResourceBundle LABELS = ResourceBundle.getBundle("example.labels");
  String title() {
    return LABELS.getString("title\\t: key");
  }
}
`,
  "src/main/resources/example/labels.properties": "title\\t\\:\\ key=Welcome\n",
  "src/main/resources/example/labels_fr.properties": "intro=Salut\n",
};

async function copySelection(
  panel: Locator,
  action: string,
  field: Locator,
  expected: string,
) {
  await panel.getByText(copyHint, { exact: true }).waitFor();
  await panel.getByRole("button", { name: action }).press("Enter");
  assert.equal(
    await field.evaluate((control) => {
      if (
        !(
          control instanceof HTMLInputElement ||
          control instanceof HTMLTextAreaElement
        ) ||
        control !== document.activeElement
      )
        return;
      const { value, selectionStart, selectionEnd } = control;
      if (selectionStart === null || selectionEnd === null) return;
      return value.slice(selectionStart, selectionEnd);
    }),
    expected,
  );
  await panel.page().keyboard.press("ControlOrMeta+c");
}

async function capture(panel: Locator, name: string) {
  if (screenshots)
    await panel.screenshot({
      path: join(screenshots, `${name}-${locale}.png`),
    });
}
async function searchWorktree(page: Page, text: string) {
  const name = label("作業ツリー内を検索", "Find in worktree");
  await page
    .getByRole("button", { name: /すべてを検索|Search everywhere/ })
    .click();
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog
    .getByRole("combobox", {
      name: label("本文を検索", "Search file contents"),
    })
    .fill(text);
  await dialog
    .getByRole("button", {
      name: label("検索", "Search"),
      exact: true,
    })
    .press("Enter");
  return dialog;
}

async function closeTestApp(app: ElectronApplication) {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      app.close(),
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(
          () => reject(Error("試験用 Electron の終了を確認できません。")),
          SHUTDOWN_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    app.process().kill("SIGKILL");
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "grove-http-reload-")));
const profile = join(scratch, "profile");
const repository = join(scratch, "repo");
const worktrees = join(scratch, "worktrees");
process.env.ADE_WORKTREES = worktrees;
const requests = new EventEmitter();
const received: (string | undefined)[] = [];
const server = createServer((request, response) => {
  received.push(request.url);
  requests.emit("accepted", response);
});
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  mkdirSync(profile);
  mkdirSync(repository);
  writeFileSync(
    join(repository, "orders.http"),
    `GET http://127.0.0.1:${address.port}/slow`,
  );
  writeFileSync(
    join(repository, "catalog.yaml"),
    `openapi: 3.1.0
info:
  title: Catalog
  version: 1.0.0
paths:
  /products:
    get:
      responses:
        "200":
          description: OK
`,
  );
  writeFileSync(join(repository, backupPath), originalBackup);
  for (const [path, contents] of Object.entries(javaFixtures)) {
    const file = join(repository, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  let sessionRoot: string;
  try {
    ({ cwd: sessionRoot } = await service.api.create(
      repository,
      "ローカル API",
    ));
  } finally {
    await service.shutdown();
    service.store.db.close();
  }
  const app = await _electron.launch({
    executablePath,
    args: [root, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: root,
    chromiumSandbox: true,
    timeout: STARTUP_TIMEOUT_MS,
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(PAGE_ACTION_TIMEOUT_MS);
    if (locale === "en") {
      await page.getByTestId("settings").click();
      const language = page.getByRole("combobox", { name: "言語 / Language" });
      await Promise.all([
        page.waitForEvent("load"),
        language.selectOption("en"),
      ]);
    }
    await page
      .getByRole("region", { name: label("セッション一覧", "Session list") })
      .getByRole("button", { name: /^ローカル API/ })
      .click();
    await page
      .getByRole("button", { name: label("ファイル", "Files"), exact: true })
      .click();
    await page.getByTitle("orders.http", { exact: true }).click();

    for (const role of ["reload", "forceReload"]) {
      await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
      await page.getByRole("button", { name: localMock }).click();
      const mock = page.getByRole("region", { name: localMock });
      await mock
        .getByRole("button", { name: label("起動する", "Start mock") })
        .press("Enter");
      const mockUrl = await mock
        .getByRole("textbox", { name: label("モック URL", "Mock URL") })
        .inputValue();
      assert.deepEqual(await (await fetch(mockUrl)).json(), { ok: true });
      await page.getByRole("button", { name: httpRequest }).press("Enter");
      const [[response]] = await Promise.all([
        once(requests, "accepted", {
          signal: AbortSignal.timeout(SOCKET_EVENT_TIMEOUT_MS),
        }),
        page
          .getByRole("region", { name: httpRequest })
          .getByRole("button", { name: label("1件を送信", "Send one request") })
          .press("Enter"),
      ]);
      const closed = once(response as ServerResponse, "close", {
        signal: AbortSignal.timeout(SOCKET_EVENT_TIMEOUT_MS),
      }).then(
        () => true,
        () => false,
      );
      const [, navigation] = await Promise.all([
        page.waitForEvent("load"),
        app.evaluate(
          ({ Menu, BrowserWindow }, { menuRole, timeoutMs }) => {
            const item = Menu.getApplicationMenu()
              ?.items.flatMap((root) => root.submenu?.items ?? [])
              .find(
                (entry) => entry.role?.toLowerCase() === menuRole.toLowerCase(),
              );
            const window = BrowserWindow.getAllWindows()[0];
            if (!item?.enabled || !window)
              throw Error(`有効なメニュー項目がありません（${menuRole}）。`);
            return new Promise<{ mainFrame: boolean; sameDocument: boolean }>(
              (accept, reject) => {
                const timer = setTimeout(
                  () =>
                    reject(
                      Error(`${menuRole} で文書が切り替わりませんでした。`),
                    ),
                  timeoutMs,
                );
                window.webContents.once("did-start-navigation", (details) => {
                  clearTimeout(timer);
                  accept({
                    mainFrame: details.isMainFrame,
                    sameDocument: details.isSameDocument,
                  });
                });
                item.click({}, window, window.webContents);
              },
            );
          },
          { menuRole: role, timeoutMs: NAVIGATION_TIMEOUT_MS },
        ),
      ]);
      assert.deepEqual(navigation, { mainFrame: true, sameDocument: false });
      await assert.rejects(
        fetch(mockUrl),
        `${role} の後もモックに接続できます。`,
      );

      assert(
        await closed,
        `${role} で主文書が切り替わった後も古い HTTP 接続が残っています。`,
      );
      assert.equal(
        await page.getByRole("region", { name: httpRequest }).count(),
        0,
      );
    }

    assert.deepEqual(received, ["/slow", "/slow"]);
    logger.info(
      "Electron の Reload と Force Reload で未完了の HTTP 接続が閉じる",
    );

    await page
      .getByRole("button", { name: label("ファイル", "Files"), exact: true })
      .click();
    await page.getByTitle("catalog.yaml", { exact: true }).click();
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await page.getByRole("button", { name: openApiOperations }).press("Enter");
    const openApi = page.getByRole("region", { name: openApiOperations });
    await openApi
      .getByRole("combobox", { name: label("操作", "Operation") })
      .selectOption({ label: "GET /products" });
    const origin = `http://127.0.0.1:${address.port}`;
    const draft = `GET ${origin}/v1/products`;
    await openApi
      .getByRole("textbox", {
        name: label("ローカルサーバー URL", "Local server URL"),
      })
      .fill(`${origin}/v1`);
    await copySelection(
      openApi,
      label("下書きを選択", "Select draft"),
      openApi.getByRole("textbox", {
        name: label(".http 下書き", ".http draft"),
      }),
      draft,
    );
    await capture(openApi, "http-draft");
    await page.keyboard.press("Escape");
    await page.getByTitle("orders.http", { exact: true }).click();
    await page
      .locator(".gc-file-host .view-line")
      .getByText(`GET ${origin}/slow`, { exact: true })
      .click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("###");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+v");
    await page
      .locator(".gc-file-host .view-line")
      .getByText(draft, { exact: true })
      .waitFor();
    await page.getByRole("button", { name: httpRequest }).press("Enter");
    await page
      .getByRole("region", { name: httpRequest })
      .getByText(draft, { exact: true })
      .waitFor();
    assert.deepEqual(received, ["/slow", "/slow"]);
    logger.info(
      "Electron で OpenAPI の下書きを貼り付け、送信せずにプレビューする",
    );
    await page
      .getByRole("button", { name: label("保存", "Save"), exact: true })
      .press("Enter");
    await page.getByText(label("保存済み", "Saved"), { exact: true }).waitFor();
    assert.deepEqual(received, ["/slow", "/slow"]);

    const prompt = page.getByTestId("prompt");
    await page.getByRole("button", { name: localMock }).press("Enter");
    const mockPanel = page.getByRole("region", { name: localMock });
    await mockPanel
      .getByRole("button", { name: label("起動する", "Start mock") })
      .press("Enter");
    const urlField = mockPanel.getByRole("textbox", {
      name: label("モック URL", "Mock URL"),
    });
    const mockUrl = await urlField.inputValue();
    assert.deepEqual(await (await fetch(mockUrl)).json(), { ok: true });
    await copySelection(
      mockPanel,
      label("URL を選択", "Select URL"),
      urlField,
      mockUrl,
    );
    await capture(mockPanel, "mock-url");
    await mockPanel
      .getByRole("button", { name: label("停止する", "Stop mock") })
      .press("Enter");
    await urlField.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await prompt.press("ControlOrMeta+v");
    assert.equal(await prompt.inputValue(), mockUrl);
    await prompt.fill("");
    logger.info("Electron でモックの URL を選択して貼り付ける");

    const javaSearch = await searchWorktree(page, "title\\t: key");
    await javaSearch
      .getByRole("option")
      .filter({ hasText: "Messages.java" })
      .click();
    await javaSearch.waitFor({ state: "hidden" });
    const editorLines = page.locator(
      '.gc-file-host[aria-busy="false"] .view-line',
    );
    await editorLines.filter({ hasText: "getString" }).waitFor();
    const lookupName = label(
      "翻訳の定義を探す",
      "Find translation definitions",
    );
    const lookup = page.getByRole("dialog", { name: lookupName });
    const translation = page.getByRole("dialog", {
      name: label("翻訳差分", "Translation comparison"),
    });
    await page.getByRole("button", { name: lookupName }).press("Enter");
    await lookup.or(translation).first().waitFor();
    const diagnostic = lookup.getByRole("status").filter({
      hasNotText: label(
        "Java のキー参照を確認しています…",
        "Checking the Java key reference…",
      ),
    });
    // Java の処理期限は子プロセスの起動から数える。前後の版照合と結果描画には通常の操作時間を確保する。
    await translation
      .or(diagnostic)
      .first()
      .waitFor({ timeout: JAVA_PROCESS_TIMEOUT_MS + PAGE_ACTION_TIMEOUT_MS });
    if (await diagnostic.isVisible())
      assert.fail(
        `翻訳の定義を開けませんでした。 ${await diagnostic.innerText()}`,
      );
    await translation
      .getByRole("combobox", {
        name: label("ロケール", "Locale"),
      })
      .selectOption("fr");
    const keyTemplate = "title\\t\\:\\ key=";
    await copySelection(
      translation,
      label("キーを選択", "Select key"),
      translation.getByRole("textbox", {
        name: label("追記するキー", "Key to add"),
      }),
      keyTemplate,
    );
    await capture(translation, "translation-key");
    await translation
      .getByRole("button", {
        name: label("labels_fr.properties を開く", "Open labels_fr.properties"),
      })
      .press("Enter");
    await translation.waitFor({ state: "hidden" });
    await editorLines.getByText("intro=Salut", { exact: true }).click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+v");
    await editorLines.getByText(keyTemplate, { exact: true }).waitFor();
    await page
      .getByRole("button", { name: label("保存", "Save"), exact: true })
      .press("Enter");
    await page.getByText(label("保存済み", "Saved"), { exact: true }).waitFor();
    logger.info("Electron で追記するキーを選択して翻訳ファイルに貼り付ける");

    const replace = await searchWorktree(page, "OLD_RATE");
    await replace.getByRole("option").filter({ hasText: backupPath }).waitFor();
    await replace
      .getByRole("button", {
        name: label("置換対象を選ぶ", "Select replacements"),
      })
      .press("Enter");
    await replace
      .getByRole("textbox", {
        name: label("置換する文字列", "Replace with"),
      })
      .fill("NEW_RATE");
    await replace
      .getByRole("checkbox", {
        name: label(
          `${backupPath} の表示中の一致行`,
          `Visible matches in ${backupPath}`,
        ),
      })
      .check();
    await replace
      .getByRole("button", {
        name: label("差分を確認", "Preview changes"),
      })
      .press("Enter");
    await replace
      .getByRole("button", {
        name: label("置換を適用", "Apply replacement"),
      })
      .press("Enter");
    await replace
      .getByText(label("置換済み", "Replaced"), { exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    await replace.waitFor({ state: "hidden" });

    const backupFile = join(sessionRoot, backupPath);
    const replacedBackup = originalBackup.replace("OLD_RATE", "NEW_RATE");
    assert.equal(readFileSync(backupFile, "utf8"), replacedBackup);
    const editedBackup = `${replacedBackup}外部エディターで追記\r\n`;
    writeFileSync(backupFile, editedBackup);
    const search = await searchWorktree(page, "NEW_RATE");
    await search.getByRole("option").filter({ hasText: backupPath }).waitFor();
    await search
      .getByRole("button", {
        name: label("置換対象を選ぶ", "Select replacements"),
      })
      .press("Enter");
    await search
      .getByRole("button", {
        name: label(
          `${backupPath} の退避内容を確認`,
          `View backup for ${backupPath}`,
        ),
      })
      .press("Enter");
    const excerpt = await search
      .getByRole("textbox", {
        name: label("置換前", "Before replacement"),
        exact: true,
      })
      .inputValue();
    assert(excerpt.startsWith("…\n"));
    assert(excerpt.includes("rate = OLD_RATE"));
    assert(excerpt.length < expectedBackupText.length);

    const savePath = join(scratch, "saved-ledger.txt");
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
      { savePath, timeoutMs: PAGE_ACTION_TIMEOUT_MS },
    );
    await search
      .getByRole("button", {
        name: label("退避ファイルを保存", "Save backup file"),
      })
      .press("Enter");
    assert.deepEqual(await download.evaluate(({ completed }) => completed), {
      filename: `before-${backupPath}`,
      state: "completed",
    });
    await download.dispose();
    assert.deepEqual(
      readFileSync(savePath),
      Buffer.from(originalBackup, "utf8"),
    );

    await copySelection(
      search,
      label("置換前の全文を選択", "Select full backup"),
      search.getByRole("textbox", {
        name: label("置換前の全文", "Full backup"),
      }),
      expectedBackupText,
    );
    await capture(search, "replacement-backup");
    await search
      .getByRole("button", {
        name: label("比較の抜粋に戻る", "Back to comparison excerpt"),
      })
      .press("Enter");
    assert.equal(
      await search
        .getByRole("textbox", {
          name: label("置換前", "Before replacement"),
          exact: true,
        })
        .inputValue(),
      excerpt,
    );
    assert.equal(
      await search
        .getByText(
          label("置換前の全文を選択しました。", "Full backup selected."),
          { exact: true },
        )
        .count(),
      0,
    );
    await search.getByText(copyHint, { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "hidden" });
    await prompt.press("ControlOrMeta+v");
    const pastedBackup = await prompt.inputValue();
    await prompt.fill("");
    await page.waitForFunction(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
    assert.equal(readFileSync(backupFile, "utf8"), editedBackup);
    // macOS paste removes the leading BOM. The selection and the downloaded
    // bytes above must still preserve it on every platform.
    const expectedPaste =
      process.platform === "darwin"
        ? expectedBackupText.slice(1)
        : expectedBackupText;
    assert(
      pastedBackup === expectedPaste,
      `貼り付けた退避内容が異なります（期待 ${expectedPaste.length} 文字、実際 ${pastedBackup.length} 文字、先頭 BOM ${pastedBackup.startsWith("\ufeff")}）。`,
    );
    logger.info(
      "Electron で置換前の全文を貼り付け、元の BOM と CRLF を含む退避ファイルを保存する",
    );
  } catch (operationError) {
    try {
      await closeTestApp(app);
    } catch (shutdownError) {
      throw new AggregateError(
        [operationError, shutdownError],
        "Electron の操作と終了が両方失敗しました。",
      );
    }
    throw operationError;
  }
  await closeTestApp(app);
} finally {
  server.closeAllConnections();
  if (server.listening) await server[Symbol.asyncDispose]();
  rmSync(scratch, { recursive: true, force: true });
}
