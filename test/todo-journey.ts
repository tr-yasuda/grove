import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Service } from "../src/service.ts";
import { logger } from "../src/platform/logger.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const ACTION_TIMEOUT_MS = 7_000;

async function waitForBridge<T>(response: Promise<T>, operation: string) {
  return Promise.race([
    response,
    delay(ACTION_TIMEOUT_MS, undefined, { ref: false }).then(() => {
      throw new Error(`ブラウザーから ${operation} を確認できませんでした。`);
    }),
  ]);
}

const scratch = mkdtempSync(join(tmpdir(), "grove-todo-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  const path = "請求.ts";
  const content =
    'const text = "// TODO: 文字列";\n\n// TODO: 請求を確かめる\n';
  writeFileSync(join(repo, path), content);
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "請求の作業");
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const cancelled = deferred<string>();
  const releaseOldResults = deferred<void>();
  const oldResultsReady = deferred<string>();
  let delayResults = false;
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, method), method);
      const operation: unknown = Reflect.get(service.api, method);
      assert(typeof operation === "function", method);
      const response = await Reflect.apply(operation, service.api, args);
      if (method === "cancelTextSearch" && typeof args[1] === "string")
        cancelled.resolve(args[1]);
      if (
        method === "searchTodos" &&
        delayResults &&
        typeof args[3] === "string"
      ) {
        delayResults = false;
        oldResultsReady.resolve(args[3]);
        await releaseOldResults.promise;
      }
      return response;
    },
  );
  await page.addInitScript((id) => {
    if (localStorage.getItem("current") === null)
      localStorage.setItem("current", JSON.stringify(id));
    window.grove = { invoke: window.invoke, on: () => () => {} };
  }, session.id);
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.locator("footer").filter({ hasText: session.cwd }).waitFor();
  const screenshotDir = process.env.GROVE_TODO_SCREENSHOTS;
  async function snapshot(name: string) {
    if (screenshotDir)
      await page.screenshot({ path: join(screenshotDir, `${name}.png`) });
  }
  async function openTodos() {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page
      .getByRole("button", { name: "TODO・FIXME", exact: true })
      .click();
  }
  await page.getByTestId("prompt").focus();
  await openTodos();
  const dialog = page.getByRole("dialog", { name: "TODO・FIXME" });
  const results = dialog.getByRole("listbox").getByRole("option");
  await results.first().waitFor();
  assert.equal(await results.count(), 1);
  const comment = results.filter({ hasText: "請求を確かめる" });
  assert.match((await comment.textContent()) ?? "", /3 行/);
  await snapshot("todo-ja-results");
  const shifted = "// 別の編集\n" + content;
  writeFileSync(join(session.cwd, path), shifted);
  await comment.click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: "ファイルが変更された" })
    .waitFor();
  await snapshot("todo-ja-stale");
  await dialog.getByRole("button", { name: "検索", exact: true }).click();
  await comment.filter({ hasText: "4 行" }).waitFor();
  const filter = dialog.getByRole("combobox", {
    name: "コメント・パスで絞り込む",
  });
  const releaseRead = deferred<void>();
  await page.exposeFunction("waitForDraft", () => releaseRead.promise);
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key);
      if (this.name === "buffers") {
        IDBObjectStore.prototype.get = get;
        request.addEventListener(
          "success",
          async (event) => {
            event.stopImmediatePropagation();
            await Reflect.get(window, "waitForDraft")();
            request.onsuccess?.call(request, event);
          },
          { once: true },
        );
      }
      return request;
    };
  });
  await filter.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await page.locator('.gc-host[aria-busy="true"]').waitFor();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  assert.equal(await page.locator(".gc-host :focus").count(), 0);
  assert.equal(
    await page.locator(".gc-bar [data-pane-entry]:focus").count(),
    1,
  );
  await snapshot("todo-ja-loading");
  await page.keyboard.press("Control+k");
  await page.getByTestId("search").waitFor();
  releaseRead.resolve();
  await page.locator('.gc-host[aria-busy="false"]').waitFor();
  assert.equal(
    await page
      .getByTestId("search")
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await page.keyboard.press("Escape");
  await page
    .locator('.gc-host[aria-busy="false"] :focus')
    .first()
    .waitFor({ state: "attached" });
  await page.keyboard.insertText("確認 ");
  await page.locator(".gc-bar").filter({ hasText: "未保存" }).waitFor();
  await page.keyboard.press("Control+s");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.equal(
    readFileSync(join(session.cwd, path), "utf8"),
    shifted.replace("// TODO: 請求", "// 確認 TODO: 請求"),
  );
  await snapshot("todo-ja-opened");
  await page.keyboard.insertText("入力途中");
  await page.locator(".gc-bar").filter({ hasText: "未保存" }).waitFor();
  await openTodos();
  await comment.waitFor();
  await comment.click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /編集中の(内容|ファイル)を保存して/ })
    .waitFor();
  await filter.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page
    .locator(".gc-host .view-line")
    .filter({ hasText: "入力途中" })
    .waitFor();
  await page.keyboard.press("Control+z");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();

  const second = await service.api.create(repo, "別の作業");
  writeFileSync(
    join(second.cwd, "receipt.tsx"),
    "<div>{/* FIXME: 別の作業の請求 */}</div>;\n",
  );
  await page.reload();
  await page.locator("footer").filter({ hasText: session.cwd }).waitFor();
  delayResults = true;
  await openTodos();
  const previousRequest = await waitForBridge(
    oldResultsReady.promise,
    "searchTodos",
  );
  await filter.press("Escape");
  assert.equal(
    await waitForBridge(cancelled.promise, "cancelTextSearch"),
    previousRequest,
  );
  await page.keyboard.press("Control+Tab");
  await page.locator("footer").filter({ hasText: second.cwd }).waitFor();
  await openTodos();
  const secondComment = results.filter({ hasText: "別の作業の請求" });
  await secondComment.waitFor();
  releaseOldResults.resolve();
  await secondComment.waitFor();
  assert.equal(
    await results.filter({ hasText: "確認 TODO: 請求を確かめる" }).count(),
    0,
  );

  await dialog
    .getByRole("combobox", { name: /^ファイル/ })
    .selectOption("changed");
  await dialog.getByRole("combobox", { name: /^種類/ }).selectOption("FIXME");
  await filter.focus();
  await filter.dispatchEvent("compositionstart");
  await filter.fill("請求");
  await filter.press("Enter");
  assert.equal(await results.count(), 0);
  await filter.dispatchEvent("compositionend");
  await filter.press("Enter");
  await secondComment.waitFor();
  assert.equal(await results.count(), 1);
  await snapshot("todo-ja-filtered");
  await filter.press("Escape");

  await page.getByTestId("settings").click();
  await page.getByLabel("言語 / Language").selectOption("en");
  await page.locator('html[lang="en"]').waitFor({ state: "attached" });
  await page.locator("footer").filter({ hasText: second.cwd }).waitFor();
  await page.setViewportSize({ width: 820, height: 650 });
  await page.keyboard.press("Control+Shift+p");
  const commands = page.getByRole("combobox", { name: "Command palette" });
  await commands.fill("TODO");
  await page.getByRole("option", { name: /TODO & FIXME/ }).click();
  const englishDialog = page.getByRole("dialog", { name: "TODO & FIXME" });
  const englishFilter = englishDialog.getByRole("combobox", {
    name: "Filter by comment or path",
  });
  const englishFixme = englishDialog
    .getByRole("listbox")
    .getByRole("option")
    .filter({ hasText: "FIXME" });
  await englishFixme.waitFor();
  await snapshot("todo-en-narrow");
  if ((await englishFixme.getAttribute("aria-selected")) !== "true")
    await englishFilter.press("ArrowDown");
  assert.equal(await englishFixme.getAttribute("aria-selected"), "true");
  await englishFilter.press("Enter");
  await englishDialog.waitFor({ state: "hidden" });
  await page
    .locator(".gc-host .view-line")
    .filter({ hasText: "別の作業の請求" })
    .waitFor();
  assert.deepEqual(errors, []);
  logger.info(
    "OK: TODO/FIXME の絞り込み、IME、版の照合、未保存の保護、走査の取消、別の作業への切り替え、キーボードでの行移動",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
