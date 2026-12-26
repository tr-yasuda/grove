import assert from "node:assert/strict";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import type { Service } from "../src/service.ts";
import { logger } from "../src/platform/logger.ts";

const reportBookmarkAbort = "grove-test-report-bookmark-abort";

async function abortNextBookmarkWrite(page: Page, deferNotification = false) {
  await page.evaluate(
    ({ deferNotification, reportBookmarkAbort }) => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        const request = put.call(this, value, key);
        const transaction = this.transaction;
        if (transaction.db.name === "grove-file-bookmarks") {
          IDBObjectStore.prototype.put = put;
          if (deferNotification) {
            const onabort = transaction.onabort;
            const notification = new Promise<void>((resolve) => {
              window.addEventListener(reportBookmarkAbort, () => resolve(), {
                once: true,
              });
            });
            transaction.onabort = (event) => {
              void notification.then(() => onabort?.call(transaction, event));
            };
            document.body.dataset.bookmarkAbortReady = "true";
          }
          transaction.abort();
        }
        return request;
      };
    },
    { deferNotification, reportBookmarkAbort },
  );
}

export async function revisitBookmarks(
  page: Page,
  service: Service,
  repo: string,
  failInspection: (fail: boolean) => void,
) {
  const session = await service.api.create(repo, "ブックマークの確認");
  const otherSession = await service.api.create(repo, "別セッションのファイル");
  writeFileSync(join(otherSession.cwd, "main.ts"), "// Other session\n");
  const directory = "請求の照合処理と集計レポート";
  const path = `${directory}/reconciliation-ledger.ts`;
  mkdirSync(join(session.cwd, directory));
  writeFileSync(join(session.cwd, path), "// Reconciliation ledger\n");

  await page.reload();
  const sessions = page.getByRole("region", { name: "セッション一覧" });
  const primary = sessions.getByRole("button", { name: /ブックマークの確認/ });
  const selectPrimary = () => primary.click();
  const fileTab = page.getByRole("button", { name: "ファイル", exact: true });
  await selectPrimary();
  await fileTab.click();

  const files = page.getByRole("region", { name: "ファイル一覧" });
  const bookmarks = page.getByRole("region", { name: "ブックマーク" });
  const openFile = (name: string) =>
    files.getByRole("button", { name, exact: true }).click();
  const bookmark = (name: string) =>
    bookmarks.getByRole("button", { name, exact: true });
  const add = (name: string) =>
    bookmark(`ブックマークに追加 · ${name}`).click();
  const mainBookmark = bookmark("main.ts");
  const enabled = page.locator("button:enabled");
  const refresh = page.getByTitle("変更を再読み込み", { exact: true });
  const removeMain = bookmarks.getByRole("list").getByRole("button", {
    name: "ブックマークを解除 · main.ts",
    exact: true,
  });
  await openFile("main.ts");

  await abortNextBookmarkWrite(page);
  await add("main.ts");
  await bookmarks
    .getByRole("alert")
    .filter({ hasText: "保存できません" })
    .waitFor();
  assert.equal(await mainBookmark.count(), 0);
  await add("main.ts");
  await mainBookmark.waitFor();

  const disclosure = bookmark("ブックマーク 1");
  const prompt = page.getByTestId("prompt");
  const focused = page.locator(":focus");
  await disclosure.focus();
  await page.keyboard.press("F6");
  assert.equal(await prompt.and(focused).count(), 1, "F6 で依頼欄へ移動する");
  await page.keyboard.press("Shift+F6");
  assert.equal(
    await disclosure.and(focused).count(),
    1,
    "Shift+F6 でファイル欄の先頭へ戻る",
  );
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(
    await mainBookmark.and(focused).count(),
    1,
    "Tab で登録したファイルへ移動する",
  );
  const screenshots = process.env.GROVE_BOOKMARKS_SCREENSHOTS;
  if (screenshots) await page.screenshot({ path: `${screenshots}-focus.png` });
  await page.keyboard.press("F6");
  assert.equal(
    await prompt.and(focused).count(),
    1,
    "項目からも F6 で依頼欄へ移動する",
  );
  await mainBookmark.focus();
  await page.keyboard.press("Shift+F6");
  assert.equal(
    await primary.and(focused).count(),
    1,
    "項目から Shift+F6 でセッション一覧へ移動する",
  );
  await page.keyboard.press("F6");
  assert.equal(
    await disclosure.and(focused).count(),
    1,
    "セッション一覧から F6 でファイル欄に入る",
  );
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(
    await files
      .getByRole("button", { name: "main.ts", exact: true })
      .and(focused)
      .count(),
    1,
    "Tab でブックマークからファイル一覧へ移動する",
  );

  await openFile(`フォルダー ${directory}/`);
  await openFile(path);
  await add(path);
  await bookmark(path).waitFor();

  await mainBookmark.and(enabled).press("Enter");
  await openFile("example.md");
  failInspection(true);
  try {
    await page.reload();
    await bookmarks.getByText(/ファイル一覧を確認できませんでした/).waitFor();
    assert.equal(await mainBookmark.isDisabled(), true);
  } finally {
    failInspection(false);
  }
  await refresh.click();
  await mainBookmark.and(enabled).press("Enter");
  const code = page.locator(".gc-host .view-line").first();
  await code.filter({ hasText: "Initial file" }).waitFor();
  assert.equal(
    (await code.textContent())?.replaceAll("\u00a0", " "),
    "// Initial file",
  );

  await code.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" draft");
  await page.locator(".gc-bar").filter({ hasText: "未保存" }).waitFor();
  const confirmation = page.waitForEvent("dialog");
  const navigation = bookmark(path).and(enabled).press("Enter");
  const dialog = await confirmation;
  assert.match(dialog.message(), /未保存の変更/);
  await dialog.dismiss();
  await navigation;
  await code.filter({ hasText: /Initial.*draft/ }).click();
  await page.keyboard.press("Control+s");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();

  await abortNextBookmarkWrite(page, true);
  await removeMain.press("Enter");
  await page.waitForFunction(
    () => document.body.dataset.bookmarkAbortReady === "true",
  );
  await sessions
    .getByRole("button", { name: /別セッションのファイル/ })
    .click();
  await fileTab.click();
  await openFile("main.ts");
  await code.filter({ hasText: "Other session" }).waitFor();
  await bookmark("ブックマーク").click();
  await bookmark("ブックマークに追加 · main.ts").and(enabled).waitFor();
  await page.evaluate(
    (event) => window.dispatchEvent(new Event(event)),
    reportBookmarkAbort,
  );
  const lateFailure = page
    .locator(".toast")
    .filter({ hasText: /ブックマークの確認.*main\.ts.*解除できません/ });
  await lateFailure.waitFor();
  assert.equal(await bookmarks.getByRole("alert").count(), 0);
  await code.filter({ hasText: "Other session" }).waitFor();
  assert.equal(await mainBookmark.count(), 0);
  assert.equal(await bookmark(path).count(), 0);
  await selectPrimary();
  await mainBookmark.and(enabled).press("Enter");
  await code.filter({ hasText: /Initial.*draft/ }).waitFor();
  await lateFailure.click();

  await openFile("example.md");
  await code.filter({ hasText: "Grove Preview" }).waitFor();
  unlinkSync(join(session.cwd, "main.ts"));
  await refresh.click();
  await files
    .getByRole("button", { name: "main.ts", exact: true })
    .waitFor({ state: "hidden" });
  const missing = bookmark("main.ts · ファイル一覧にありません");
  assert.equal(await missing.isDisabled(), true);
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

  await removeMain.press("Enter");
  await missing.waitFor({ state: "hidden" });
  assert.equal(
    await bookmark("ブックマーク 1").evaluate(
      (button) => button === document.activeElement,
    ),
    true,
  );
  await page.reload();
  await bookmark(path).waitFor();
  assert.equal(await removeMain.count(), 0);

  await page.setViewportSize({ width: 760, height: 640 });
  await page.getByTestId("settings").click();
  await page.getByLabel("言語 / Language", { exact: true }).selectOption("en");
  await page.waitForFunction(() => document.documentElement.lang === "en");
  const englishBookmarks = page.getByRole("region", { name: "Bookmarks" });
  await englishBookmarks
    .getByRole("button", { name: path, exact: true })
    .and(enabled)
    .press("Enter");
  await code.filter({ hasText: "Reconciliation ledger" }).waitFor();
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-en-narrow.png` });
  const remove = englishBookmarks
    .getByRole("list")
    .getByRole("button", { name: `Remove bookmark · ${path}`, exact: true });
  await remove.press("Enter");
  await remove.waitFor({ state: "hidden" });
  assert.equal(
    await englishBookmarks
      .getByRole("button", { name: "Bookmarks", exact: true })
      .evaluate((button) => button === document.activeElement),
    true,
  );
  logger.info(
    "OK: ファイルのブックマークを登録・再表示・解除し、保存中断、別セッション、未保存の編集、削除されたパス、F6 と Tab の移動を確認",
  );
}
