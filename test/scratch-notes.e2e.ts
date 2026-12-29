import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { browserSelection } from "./chromium.ts";
import { waitWithin } from "./fixtures/waitWithin.ts";

const operationTimeoutMs = 8_000;
const profile = await mkdtemp(join(tmpdir(), "grove-scratch-notes-"));
const service = new Service(join(profile, "grove.sqlite"), () => {});
const screenshots = process.env.GROVE_SCRATCH_SCREENSHOTS;
const launchProfile = () =>
  chromium.launchPersistentContext(join(profile, "browser"), {
    ...browserSelection(process.env.CHROMIUM, process.env.CHROMIUM_CHANNEL),
    args: ["--allow-file-access-from-files", "--disable-gpu"],
    viewport: { width: 1280, height: 800 },
  });
let browser = await launchProfile();

try {
  let page = browser.pages()[0] ?? (await browser.newPage());
  const errors: string[] = [];
  const requests = new Set<string>();
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  async function connectPage(target: Page) {
    target.setDefaultTimeout(operationTimeoutMs);
    target.on("pageerror", (error) => errors.push(error.message));
    await target.exposeFunction("invoke", (key: string, ...args: unknown[]) => {
      requests.add(key);
      return dispatchDesktopRequest(handlers, key, args);
    });
    await target.addInitScript(() => {
      window.grove = { invoke: window.invoke, on: () => () => {} };
    });
    await target.goto(new URL("../dist/index.html", import.meta.url).href);
  }

  async function holdScratchTransaction(
    target: Page,
    mode: IDBTransactionMode,
  ) {
    await target.evaluate((heldMode) => {
      const startTransaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args) {
        const transaction = startTransaction.apply(this, args);
        if (
          this.name === "grove-scratch-notes" &&
          transaction.mode === heldMode &&
          transaction.objectStoreNames.contains("bodies")
        ) {
          IDBDatabase.prototype.transaction = startTransaction;
          Object.defineProperty(transaction, "oncomplete", {
            set(callback: (this: IDBTransaction, event: Event) => void) {
              transaction.addEventListener(
                "complete",
                (event) => {
                  window.addEventListener(
                    "release-scratch-transaction",
                    () => {
                      callback.call(transaction, event);
                      document.documentElement.dataset.scratchTransaction =
                        "released";
                    },
                    { once: true },
                  );
                  document.documentElement.dataset.scratchTransaction =
                    "pending";
                },
                { once: true },
              );
            },
          });
        }
        return transaction;
      };
    }, mode);
  }

  function scratchDialog(target: Page) {
    return target.getByRole("dialog", { name: "スクラッチ", exact: true });
  }
  async function openNotes(target = page) {
    await target.getByRole("dialog", { name: "新規セッション" }).waitFor();
    await target.keyboard.press("Escape");
    await target
      .getByRole("button", { name: "スクラッチ", exact: true })
      .click();
  }

  const unavailable = await browser.newPage();
  const client = await browser.newCDPSession(unavailable);
  await client.send("Network.enable");
  await client.send("Network.setBlockedURLs", {
    urls: ["*assets/ScratchNotes-*.js"],
  });
  await connectPage(unavailable);
  await openNotes(unavailable);
  await scratchDialog(unavailable)
    .getByRole("alert")
    .filter({ hasText: "スクラッチを読み込めませんでした" })
    .waitFor();
  if (screenshots)
    await unavailable.screenshot({
      path: join(screenshots, "scratch-load-error-ja.png"),
    });
  await unavailable.keyboard.press("Escape");
  await scratchDialog(unavailable).waitFor({ state: "hidden" });
  assert(
    await unavailable
      .getByRole("button", { name: "スクラッチ", exact: true })
      .evaluate((element) => document.activeElement === element),
  );
  await unavailable.close();

  await connectPage(page);
  let notes = scratchDialog(page);
  await openNotes();
  await notes.getByRole("button", { name: "新規スクラッチ" }).click();
  await notes
    .getByRole("textbox", { name: "名前", exact: true })
    .fill("比較式");
  let code = notes.locator(".monaco-editor .view-lines");
  await code.click();
  await page.keyboard.insertText("Math.max(18, 24)");
  await page.keyboard.press("Shift+F6");
  assert(
    await notes
      .getByRole("combobox", { name: "言語", exact: true })
      .evaluate((element) => element === document.activeElement),
  );
  await code.click();
  await page.keyboard.press("F6");
  const firstSave = notes.getByRole("button", { name: "保存", exact: true });
  assert(
    await firstSave.evaluate((button) => button === document.activeElement),
  );
  await page.keyboard.press("Enter");
  await notes.getByText("保存済み", { exact: true }).waitFor();
  await notes.getByRole("button", { name: "新規スクラッチ" }).click();
  await notes
    .getByRole("textbox", { name: "名前", exact: true })
    .fill("料金の計算");
  await notes
    .getByRole("combobox", { name: "言語", exact: true })
    .selectOption("typescript");
  await code.click();
  await page.keyboard.insertText("const total: number = 12 * 3;");
  await notes.getByRole("button", { name: "保存", exact: true }).click();
  await notes.getByText("保存済み", { exact: true }).waitFor();
  await notes
    .getByRole("button", { name: "閉じる", exact: true })
    .last()
    .click();

  await browser.close();
  browser = await launchProfile();
  page = browser.pages()[0] ?? (await browser.newPage());
  await connectPage(page);
  notes = scratchDialog(page);
  code = notes.locator(".monaco-editor .view-lines");
  await openNotes();
  await notes
    .getByRole("combobox", { name: "スクラッチ一覧" })
    .selectOption({ label: "比較式" });
  await code.getByText("Math.max(18, 24)", { exact: true }).waitFor();
  await notes
    .getByRole("combobox", { name: "スクラッチ一覧" })
    .selectOption({ label: "料金の計算" });
  assert.equal(
    await notes
      .getByRole("combobox", { name: "言語", exact: true })
      .inputValue(),
    "typescript",
  );
  await code
    .locator(".view-line")
    .filter({ hasText: "const total: number = 12 * 3;" })
    .waitFor();
  process.stdout.write(
    "複数のスクラッチから選び、保存した言語と本文を確認しました。\n",
  );

  const draftName = notes.getByRole("textbox", { name: "名前", exact: true });
  await draftName.fill("料金の計算（編集中）");
  async function rejectDiscard(action: () => Promise<unknown>) {
    const warning = page.waitForEvent("dialog", {
      predicate: (dialog) => dialog.type() === "confirm",
    });
    await Promise.all([
      action(),
      warning.then(async (dialog) => {
        assert.match(dialog.message(), /未保存/);
        await dialog.dismiss();
      }),
    ]);
    assert.equal(await draftName.inputValue(), "料金の計算（編集中）");
  }
  await rejectDiscard(() => page.keyboard.press("Escape"));
  await rejectDiscard(() =>
    notes.getByRole("button", { name: "新規スクラッチ" }).click(),
  );
  await rejectDiscard(() =>
    notes
      .getByRole("combobox", { name: "スクラッチ一覧" })
      .selectOption({ label: "比較式" }),
  );
  await rejectDiscard(() =>
    notes
      .locator("section")
      .getByRole("button", { name: "閉じる", exact: true })
      .click(),
  );
  await rejectDiscard(() =>
    notes.locator("button.backdrop").click({ position: { x: 3, y: 3 } }),
  );
  const unloadWarning = page.waitForEvent("dialog", {
    predicate: (dialog) => dialog.type() === "beforeunload",
  });
  await Promise.all([
    page.close({ runBeforeUnload: true }),
    unloadWarning.then((dialog) => dialog.dismiss()),
  ]);
  assert.equal(await draftName.inputValue(), "料金の計算（編集中）");
  process.stdout.write(
    "未保存の入力を切り替え・閉じる・終了から保護できることを確認しました。\n",
  );
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (
        this.transaction.db.name === "grove-scratch-notes" &&
        (this.name === "bodies" ||
          !this.transaction.objectStoreNames.contains("bodies"))
      ) {
        IDBObjectStore.prototype.put = original;
        throw new DOMException("Storage exhausted", "QuotaExceededError");
      }
      return original.apply(this, args);
    };
  });
  const save = notes.getByRole("button", { name: "保存", exact: true });
  await save.click();
  await notes
    .getByRole("alert")
    .filter({ hasText: /保存できません/ })
    .waitFor();
  assert.equal(await draftName.inputValue(), "料金の計算（編集中）");
  await rejectDiscard(() => page.keyboard.press("Escape"));
  const other = await page.context().newPage();
  await connectPage(other);
  await openNotes(other);
  const otherNotes = scratchDialog(other);
  await otherNotes
    .getByRole("combobox", { name: "スクラッチ一覧" })
    .selectOption({ label: "料金の計算" });
  await otherNotes
    .locator(".monaco-editor .view-line")
    .filter({ hasText: "const total: number = 12 * 3;" })
    .waitFor();
  assert.equal(
    await otherNotes
      .getByRole("option", { name: "料金の計算（編集中）" })
      .count(),
    0,
  );
  await page.evaluate(() => {
    const original = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (args[0] === "grove-scratch-notes") {
        document.documentElement.dataset.scratchSaveStarted = "true";
        IDBFactory.prototype.open = original;
      }
      return original.apply(this, args);
    };
  });
  await code.click();
  await page.keyboard.press("Control+a");
  const ime = await page.context().newCDPSession(page);
  await ime.send("Input.imeSetComposition", {
    text: "けいさん",
    selectionStart: 0,
    selectionEnd: 4,
  });
  await page.keyboard.press("Control+s");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.dataset.scratchSaveStarted,
    ),
    undefined,
  );
  await ime.send("Input.insertText", { text: "const total: number = 12 * 3;" });
  await ime.detach();
  await code
    .locator(".view-line")
    .filter({ hasText: "const total: number = 12 * 3;" })
    .waitFor();
  await holdScratchTransaction(page, "readwrite");
  await page.keyboard.press("Control+s");
  await page.waitForFunction(
    () => document.documentElement.dataset.scratchTransaction === "pending",
  );
  assert.equal(
    await notes.locator("section").getAttribute("aria-busy"),
    "true",
  );
  assert(await save.isDisabled());
  await page.keyboard.press("Escape");
  await notes.waitFor();
  assert.equal(await draftName.inputValue(), "料金の計算（編集中）");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("release-scratch-transaction")),
  );
  await notes.getByText("保存済み", { exact: true }).waitFor();
  process.stdout.write(
    "容量不足時に編集内容が残り、Ctrl+S で保存し直せることを確認しました。\n",
  );

  await other.reload();
  await openNotes(other);
  await otherNotes
    .getByRole("combobox", { name: "スクラッチ一覧" })
    .selectOption({ label: "料金の計算（編集中）" });
  await draftName.fill("手元の料金");
  const otherName = otherNotes.getByRole("textbox", {
    name: "名前",
    exact: true,
  });
  await otherName.fill("先に保存した料金");
  const otherCode = otherNotes.locator(".monaco-editor .view-lines");
  await otherCode.click();
  await other.keyboard.press("Control+a");
  await other.keyboard.insertText("const total: number = 12 * 5;");
  await otherNotes.getByRole("button", { name: "保存", exact: true }).click();
  await otherNotes.getByText("保存済み", { exact: true }).waitFor();
  await save.click();
  await notes
    .getByRole("alert")
    .filter({ hasText: /別の画面/ })
    .waitFor();
  if (screenshots)
    await page.screenshot({
      path: join(screenshots, "scratch-notes-conflict-ja.png"),
    });
  assert.equal(await draftName.inputValue(), "手元の料金");
  await notes.getByRole("button", { name: "別名で編集", exact: true }).click();
  await draftName.fill("料金の控え");
  await save.click();
  await notes.getByText("保存済み", { exact: true }).waitFor();
  const list = notes.getByRole("combobox", { name: "スクラッチ一覧" });
  await list.selectOption({ label: "先に保存した料金" });
  await code
    .locator(".view-line")
    .filter({ hasText: "const total: number = 12 * 5;" })
    .waitFor();
  await list.selectOption({ label: "料金の控え" });
  await code
    .locator(".view-line")
    .filter({ hasText: "const total: number = 12 * 3;" })
    .waitFor();
  await other.close();
  process.stdout.write(
    "並行編集で先に保存した本文と手元の本文を両方保持しました。\n",
  );
  await draftName.fill("先に保存した料金");
  await save.click();
  await notes
    .getByRole("alert")
    .filter({ hasText: /同じ名前/ })
    .waitFor();
  assert.equal(await draftName.inputValue(), "先に保存した料金");
  await draftName.fill("料金の控え");

  const archive = notes.getByRole("button", { name: "アーカイブへ移す" });
  await code.click();
  await page.keyboard.press("F6");
  assert(await archive.evaluate((button) => button === document.activeElement));
  async function confirmArchive(accept: boolean) {
    const warning = page.waitForEvent("dialog", {
      predicate: (dialog) => dialog.type() === "confirm",
    });
    await Promise.all([
      archive.click(),
      warning.then(async (dialog) => {
        assert.match(dialog.message(), /料金の控え/);
        if (accept) await dialog.accept();
        else await dialog.dismiss();
      }),
    ]);
  }
  await confirmArchive(false);
  assert.equal(
    await list.locator("option:checked").textContent(),
    "料金の控え",
  );
  await confirmArchive(true);
  await list
    .getByRole("option", { name: "料金の控え" })
    .waitFor({ state: "detached" });
  assert(await list.evaluate((element) => element === document.activeElement));
  await notes
    .locator("section")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
  await page.getByRole("button", { name: "スクラッチ", exact: true }).click();
  const showArchived = notes.getByRole("checkbox", {
    name: "アーカイブを表示",
  });
  await showArchived.check();
  await list.selectOption({ label: "料金の控え" });
  await code
    .locator(".view-line")
    .filter({ hasText: "const total: number = 12 * 3;" })
    .waitFor();
  assert.equal(await draftName.isEditable(), false);
  if (screenshots)
    await page.screenshot({
      path: join(screenshots, "scratch-notes-archived-ja.png"),
    });
  await notes.getByRole("button", { name: "復元", exact: true }).click();
  await notes.getByText("保存済み", { exact: true }).waitFor();
  assert.equal(await showArchived.isChecked(), false);
  assert.equal(
    await list.locator("option:checked").textContent(),
    "料金の控え",
  );
  assert(
    await draftName.evaluate((element) => element === document.activeElement),
  );
  process.stdout.write(
    "同名の保存を止め、アーカイブ前の確認と復元を確認しました。\n",
  );
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "scratch-notes-ja.png") });
  await notes
    .locator("section")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
  await page.getByTestId("settings").click();
  await page
    .getByRole("combobox", { name: "言語 / Language" })
    .selectOption("en");
  await page
    .getByRole("dialog", { name: "New session", exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 460, height: 720 });
  await page.keyboard.press("Control+Shift+p");
  const palette = page.getByRole("dialog", {
    name: "Command palette",
    exact: true,
  });
  await palette.getByRole("combobox").fill("Scratch notes");
  await palette.getByRole("option", { name: /Scratch notes/ }).waitFor();
  await page.keyboard.press("Enter");
  const english = page.getByRole("dialog", {
    name: "Scratch notes",
    exact: true,
  });
  await english
    .getByRole("combobox", { name: "Scratch notes list" })
    .selectOption({ label: "料金の控え" });
  await english
    .locator(".monaco-editor .view-line")
    .filter({ hasText: "const total: number = 12 * 3;" })
    .waitFor();
  assert(
    await english
      .locator("section.dialog")
      .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
  );
  if (screenshots)
    await page.screenshot({
      path: join(screenshots, "scratch-notes-en-narrow.png"),
    });
  await english
    .locator("section")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.evaluate(() => {
    const original = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...args) {
      if (args[0] === "grove-scratch-notes") {
        IDBFactory.prototype.open = original;
        throw new DOMException(
          "Scratch storage is temporarily unavailable",
          "UnknownError",
        );
      }
      return original.apply(this, args);
    };
  });
  await page
    .getByRole("button", { name: "Scratch notes", exact: true })
    .click();
  await english
    .getByRole("alert")
    .filter({ hasText: "Couldn't load scratch notes." })
    .waitFor();
  if (screenshots)
    await page.screenshot({
      path: join(screenshots, "scratch-notes-read-retry-en-narrow.png"),
    });
  await english.getByRole("button", { name: "Retry", exact: true }).click();
  await english
    .getByRole("combobox", { name: "Scratch notes list" })
    .selectOption({ label: "料金の控え" });
  await english
    .locator(".monaco-editor .view-line")
    .filter({ hasText: "const total: number = 12 * 3;" })
    .waitFor();
  await english
    .locator("section")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  const seedNotes = page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("grove-scratch-notes", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(
          ["notes", "bodies"],
          "readwrite",
        );
        const summaries = transaction.objectStore("notes");
        const bodies = transaction.objectStore("bodies");
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
        for (let index = 0; index < 512; index++) {
          const id = crypto.randomUUID();
          summaries.put({
            id,
            name: `Sample ${String(index).padStart(3, "0")}`,
            language: "plaintext",
            archived: false,
            revision: 1,
          });
          bodies.put(`Body for sample ${index}`, id);
        }
      });
    } finally {
      database.close();
    }
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (
        this.transaction.db.name === "grove-scratch-notes" &&
        this.name === "bodies"
      )
        throw new Error("An open scratch list must not read all bodies");
      return getAll.apply(this, args);
    };
  });
  await waitWithin(
    seedNotes,
    operationTimeoutMs,
    "スクラッチ512件の準備が完了しませんでした。",
  );
  await holdScratchTransaction(page, "readonly");
  await page
    .getByRole("button", { name: "Scratch notes", exact: true })
    .click();
  const englishList = english.getByRole("combobox", {
    name: "Scratch notes list",
  });
  await englishList.selectOption({ label: "Sample 511" });
  await page.waitForFunction(
    () => document.documentElement.dataset.scratchTransaction === "pending",
  );
  await englishList.selectOption({ label: "Sample 510" });
  const englishCode = english.locator(".monaco-editor .view-line");
  await englishCode.filter({ hasText: "Body for sample 510" }).waitFor();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("release-scratch-transaction")),
  );
  await page.waitForFunction(
    () => document.documentElement.dataset.scratchTransaction === "released",
  );
  assert.equal(
    await englishCode.filter({ hasText: "Body for sample 511" }).count(),
    0,
  );
  await englishCode.filter({ hasText: "Body for sample 510" }).waitFor();
  process.stdout.write(
    "512件を追加した一覧で本文を個別に読み込み、古い応答を無視しました。\n",
  );
  for (const method of ["choose", "create", "write", "send"])
    assert.equal(requests.has(method), false, method);
  assert.deepEqual(errors, []);
  process.stdout.write(
    "独立したプロファイルを閉じて開き直し、保存したスクラッチと日英の入口を確認しました。\n",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(profile, { recursive: true, force: true });
}
