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
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-editor-snippets-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  const path = "sample.css";
  const initialText = "/* before */\n.\ncolor:\n/* after */\n";
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  writeFileSync(join(repository, path), initialText);
  writeFileSync(join(repository, "plain.txt"), "plain\n");
  writeFileSync(join(repository, "Makefile"), "\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "定型コードの試験");
  const context = await browser.newContext({
    viewport: { width: 1360, height: 800 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let holdFileRead: (() => Promise<void>) | undefined;
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      if (
        method === "readEditorText" &&
        args[0] === session.id &&
        args[1] === path
      ) {
        const hold = holdFileRead;
        holdFileRead = undefined;
        if (hold) await hold();
      }
      assert(Object.hasOwn(service.api, method), method);
      const operation: unknown = Reflect.get(service.api, method);
      assert(typeof operation === "function", method);
      return Reflect.apply(operation, service.api, args);
    },
  );
  await page.addInitScript(
    ({ id, path }) => {
      if (!sessionStorage.getItem("snippet-test-recovery")) {
        sessionStorage.setItem("snippet-test-recovery", "checked");
        const get = IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get = function (...args) {
          const request = get.apply(this, args);
          if (this.transaction.db.name === "grove-recovery") {
            IDBObjectStore.prototype.get = get;
            Object.defineProperty(request, "onsuccess", {
              set(callback: (this: IDBRequest, event: Event) => void) {
                request.addEventListener(
                  "success",
                  (event) => {
                    window.addEventListener(
                      "release-snippet-recovery",
                      () => callback.call(request, event),
                      { once: true },
                    );
                    document.documentElement.dataset.snippetRecoveryReady =
                      "true";
                  },
                  { once: true },
                );
              },
            });
          }
          return request;
        };
      }

      if (localStorage.getItem("current") === null) {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
      }
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { id: session.id, path },
  );

  const snippets = page.getByRole("region", {
    name: "定型コード",
    exact: true,
  });
  const openSnippets = page.getByRole("button", {
    name: "定型コード",
    exact: true,
  });
  const code = page.locator(".grove-code .view-line");
  const openFile = () =>
    page.locator('.gc-file-host[aria-busy="false"]').waitFor();
  const visibleText = async () =>
    (await code.allTextContents()).join("\n").replaceAll("\u00a0", " ");
  const screenshots = process.env.GROVE_SNIPPET_SCREENSHOTS;
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.waitForFunction(
    () => document.documentElement.dataset.snippetRecoveryReady === "true",
  );
  await page.locator('.gc-file-host[aria-busy="true"]').waitFor();
  assert.equal(await openSnippets.count(), 0);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("release-snippet-recovery")),
  );
  await openFile();
  const refreshedText = initialText + "/* refreshed */\n";
  writeFileSync(join(session.cwd, path), refreshedText);
  const readStarted = deferred<void>();
  const releaseFileRead = deferred<void>();
  holdFileRead = () => {
    readStarted.resolve();
    return releaseFileRead.promise;
  };
  await page.getByTitle("変更を再読み込み", { exact: true }).click();
  await Promise.race([
    readStarted.promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("ファイルの再取得が始まりませんでした")),
        8_000,
      ).unref(),
    ),
  ]);
  await openSnippets.click();
  await snippets.getByRole("button", { name: "新規登録" }).click();
  await snippets.getByRole("textbox", { name: "短い名前" }).fill("wrap");
  await snippets
    .getByRole("textbox", { name: "定型コードの本文" })
    .fill(
      '["{{1:left}}", "{{2:right}}", "$TM_SELECTED_TEXT", "${USER}", "$CLIPBOARD", "\\"]{{0}}',
    );
  releaseFileRead.resolve();
  await code.filter({ hasText: "/* refreshed */" }).waitFor();
  assert.equal(
    await snippets.getByRole("textbox", { name: "短い名前" }).inputValue(),
    "wrap",
  );
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-ja-form.png` });
  await snippets.getByRole("button", { name: "登録する" }).click();
  await snippets.getByRole("button", { name: "編集 · wrap" }).waitFor();
  await snippets.getByRole("button", { name: "新規登録" }).click();
  await snippets.getByRole("textbox", { name: "短い名前" }).fill("wrap");
  const duplicateBody = snippets.getByRole("textbox", {
    name: "定型コードの本文",
  });
  const duplicateName = snippets.getByRole("textbox", { name: "短い名前" });
  const submit = snippets.getByRole("button", { name: "登録する" });
  const longName = "x".repeat(33);
  await duplicateName.fill(longName);
  await submit.click();
  await snippets
    .getByRole("alert")
    .filter({ hasText: /1〜32文字/ })
    .waitFor();
  assert.equal(await duplicateName.inputValue(), longName);
  await duplicateName.fill("wrap");
  const longBody = "x".repeat(16_385);
  await duplicateBody.fill(longBody);
  await submit.click();
  await snippets
    .getByRole("alert")
    .filter({ hasText: /16,?384 UTF-16/ })
    .waitFor();
  assert.equal(await duplicateBody.inputValue(), longBody);
  await duplicateBody.fill("重複時にも残る本文");
  await submit.click();
  await snippets
    .getByRole("alert")
    .filter({ hasText: "この短い名前は登録済みです。" })
    .waitFor();
  assert.equal(await duplicateBody.inputValue(), "重複時にも残る本文");
  const reloadWarning = page.waitForEvent("dialog", {
    predicate: (dialog) => dialog.type() === "beforeunload",
  });
  await page.evaluate(() => {
    setTimeout(() => location.reload(), 0);
  });
  await (await reloadWarning).dismiss();
  assert.equal(await duplicateBody.inputValue(), "重複時にも残る本文");
  const discardWarning = page.waitForEvent("dialog", {
    predicate: (dialog) => dialog.type() === "confirm",
  });
  const cancelDraft = snippets
    .getByRole("button", { name: "キャンセル", exact: true })
    .click();
  await (await discardWarning).accept();
  await cancelDraft;
  await snippets.getByRole("button", { name: "編集 · wrap" }).waitFor();

  await page.reload();
  await openFile();
  await page.getByTestId("file").filter({ hasText: "plain.txt" }).click();
  await openFile();
  await code
    .nth(0)
    .filter({ hasText: /^plain$/ })
    .waitFor();
  await openSnippets.click();
  await snippets.getByRole("button", { name: "編集 · wrap" }).waitFor();
  await snippets.getByRole("button", { name: "閉じる", exact: true }).click();
  const settings = page.getByTestId("settings");
  const commandBinding = page.getByRole("textbox", {
    name: "コマンドパレット",
    exact: true,
  });
  await settings.click();
  await commandBinding.press("Control+Alt+Space");
  assert.equal(await commandBinding.inputValue(), "Ctrl+Alt+ ");
  await page.keyboard.press("Escape");
  await code.nth(1).click();
  await page.keyboard.type("wrap");
  await assert.rejects(
    page.getByRole("option", { name: /wrap/ }).waitFor({ timeout: 250 }),
    { name: "TimeoutError" },
  );
  await page.keyboard.press("Enter");
  await code
    .nth(1)
    .filter({ hasText: /^wrap$/ })
    .waitFor();
  await code.nth(2).waitFor();
  await code.nth(1).click();
  await page.keyboard.press("Control+Alt+Space");
  const commands = page.getByRole("dialog", {
    name: "コマンドパレット",
    exact: true,
  });
  await commands.waitFor();
  await page.keyboard.press("Escape");
  await settings.click();
  await commandBinding.press("Control+Shift+p");
  await page.keyboard.press("Escape");
  await code.nth(1).click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await page.getByTestId("file").filter({ hasText: path }).click();
  await openFile();
  await code.nth(0).filter({ hasText: "/* before */" }).waitFor();
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "readText", {
      value: async () => {
        document.documentElement.dataset.snippetReadClipboard = "true";
        return "clipboard fixture";
      },
    });
  });
  await code.nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.type("wrap");
  await page.keyboard.press("Control+Alt+Space");
  await page.getByRole("option", { name: /wrap/ }).waitFor();
  await page.keyboard.press("Enter");
  await code.filter({ hasText: /^\.\["left"/ }).waitFor();
  assert.match(
    await visibleText(),
    /\["left", "right", "\$TM_SELECTED_TEXT", "\$\{USER\}", "\$CLIPBOARD", "\\"\]/,
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.dataset.snippetReadClipboard,
    ),
    undefined,
  );
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-ja-insert.png` });
  await page.keyboard.press("Control+z");
  await code.filter({ hasText: /^\.wrap$/ }).waitFor();
  await page
    .locator(".gc-file-host .snippet-placeholder")
    .first()
    .waitFor({ state: "hidden" });
  await code.nth(1).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Control+Alt+Space");
  await page.getByRole("option", { name: /wrap/ }).waitFor();
  await page.keyboard.press("Enter");
  const inputMethod = await page.context().newCDPSession(page);
  await inputMethod.send("Input.imeSetComposition", {
    text: "ひとつ",
    selectionStart: 0,
    selectionEnd: 3,
  });
  await inputMethod.send("Input.insertText", { text: "一つ" });
  await inputMethod.detach();
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("二つ");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.insertText("壱");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("!");
  await code.filter({ hasText: /^\.\[.*壱.*二つ.*\]!/ }).waitFor();
  await code.nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type("wrap");
  await page.keyboard.press("Control+Alt+Space");
  await page.getByRole("option", { name: /wrap/ }).waitFor();
  await page.keyboard.press("Enter");
  await code.filter({ hasText: /^color:\["left"/ }).waitFor();
  await page.keyboard.press("Control+z");
  await code.filter({ hasText: /^color:wrap$/ }).waitFor();
  await page.keyboard.press("Control+z");
  await code.filter({ hasText: /^color:$/ }).waitFor();
  assert.equal(readFileSync(join(session.cwd, path), "utf8"), refreshedText);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("保存済み", { exact: true }).waitFor();
  const expanded = readFileSync(join(session.cwd, path), "utf8");
  assert.equal(
    expanded,
    '/* before */\n.["壱", "二つ", "$TM_SELECTED_TEXT", "${USER}", "$CLIPBOARD", "\\"]!\ncolor:\n/* after */\n/* refreshed */\n',
  );
  assert.equal(readFileSync(join(repository, path), "utf8"), initialText);

  await page.getByTestId("settings").click();
  await page
    .getByRole("combobox", { name: "言語 / Language" })
    .selectOption("en");
  await openFile();
  await page.setViewportSize({ width: 1020, height: 660 });
  const englishSnippets = page.getByRole("region", {
    name: "Snippets",
    exact: true,
  });
  await page.getByRole("button", { name: "Snippets", exact: true }).click();
  await englishSnippets.getByRole("button", { name: "Edit · wrap" }).click();
  const newName = englishSnippets.getByRole("textbox", { name: "Short name" });
  const newBody = englishSnippets.getByRole("textbox", {
    name: "Snippet body",
  });
  await newName.fill("wrap_line");
  await newBody.fill("// {{1:note}}");
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-en-narrow.png` });

  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === "grove-code-snippets") {
        IDBObjectStore.prototype.put = put;
        throw new DOMException("Storage exhausted", "QuotaExceededError");
      }
      return put.apply(this, args);
    };
  });
  const saveChanges = englishSnippets.getByRole("button", {
    name: "Save changes",
  });
  await saveChanges.click();
  await englishSnippets
    .getByRole("alert")
    .filter({ hasText: "Couldn't save the change." })
    .waitFor();
  assert.equal(await newName.inputValue(), "wrap_line");
  assert.equal(await newBody.inputValue(), "// {{1:note}}");
  await saveChanges.click();
  await englishSnippets
    .getByRole("button", { name: "Edit · wrap_line" })
    .click();
  assert.equal(await newBody.inputValue(), "// {{1:note}}");

  await englishSnippets
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await newName.press("Enter");
  await englishSnippets
    .getByRole("button", { name: "Delete snippet", exact: true })
    .waitFor();
  assert.equal(await newName.inputValue(), "wrap_line");
  await englishSnippets
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await englishSnippets
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await page.evaluate(() => {
    const openTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const transaction = openTransaction.apply(this, args);
      if (
        this.name === "grove-code-snippets" &&
        transaction.mode === "readwrite"
      ) {
        IDBDatabase.prototype.transaction = openTransaction;
        Object.defineProperty(transaction, "oncomplete", {
          set(callback: (this: IDBTransaction, event: Event) => void) {
            transaction.addEventListener(
              "complete",
              (event) => {
                window.addEventListener(
                  "release-snippet-save",
                  () => callback.call(transaction, event),
                  { once: true },
                );
                document.documentElement.dataset.snippetSaved = "true";
              },
              { once: true },
            );
          },
        });
      }
      return transaction;
    };
  });
  await englishSnippets
    .getByRole("button", { name: "Delete snippet", exact: true })
    .click();
  await page.waitForFunction(
    () => document.documentElement.dataset.snippetSaved === "true",
  );
  const closeWarning = page.waitForEvent("dialog", {
    predicate: (dialog) => dialog.type() === "beforeunload",
  });
  assert.equal(await englishSnippets.getAttribute("aria-busy"), "true");
  await Promise.all([
    page.close({ runBeforeUnload: true }),
    closeWarning.then((dialog) => dialog.dismiss()),
  ]);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("release-snippet-save")),
  );
  await englishSnippets.getByText("No snippets yet.").waitFor();
  await englishSnippets
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page
    .locator(".gc-file-host :focus")
    .first()
    .waitFor({ state: "attached" });
  await page.reload();
  await openFile();
  await page.getByRole("button", { name: "Snippets", exact: true }).click();
  await englishSnippets.getByText("No snippets yet.").waitFor();
  assert.equal(readFileSync(join(session.cwd, path), "utf8"), expanded);
  await englishSnippets
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.getByRole("button", { name: "Snippets", exact: true }).click();
  await englishSnippets.getByRole("button", { name: "New snippet" }).click();
  await newName.fill("mkready");
  await newBody.fill("all:\n\t@echo ready");
  await englishSnippets
    .getByRole("button", { name: "Register snippet" })
    .click();
  await englishSnippets
    .getByRole("button", { name: "Edit · mkready" })
    .waitFor();
  await englishSnippets
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.getByTestId("file").filter({ hasText: "Makefile" }).click();
  await openFile();
  await code.nth(0).click();
  await page.keyboard.type("mkready");
  await page.keyboard.press("Control+Alt+Space");
  await page.getByRole("option", { name: /mkready/ }).waitFor();
  await page.keyboard.press("Enter");
  await code.filter({ hasText: "@echo ready" }).waitFor();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Saved", { exact: true }).waitFor();
  assert.equal(
    readFileSync(join(session.cwd, "Makefile"), "utf8"),
    "all:\n\t@echo ready\n",
  );
  await page.getByRole("button", { name: /^Changes [0-9]+$/ }).click();
  await page.getByTestId("change").filter({ hasText: path }).click();
  await page.locator(".monaco-diff-editor").waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Snippets", exact: true }).count(),
    0,
  );
  assert.deepEqual(errors, []);
  process.stdout.write(
    "定型コードを登録し、再読み込み後に展開・Undo・Tab 入力を確認しました。\n",
  );
} finally {
  await browser.close();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
