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
import { pathToFileURL } from "node:url";
import { Service } from "../src/service.ts";
import { logger } from "../src/platform/logger.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-line-bookmarks-"));
const repo = join(scratch, "repo");
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "notes.txt"), "準備\n目印\n後片付け\n");
  writeFileSync(join(repo, "other.txt"), "別ファイル\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "行ブックマークの確認");
  const otherSession = await service.api.create(repo, "行ブックマークの分離");
  const worktreeFile = join(session.cwd, "notes.txt");
  const page = await browser.newPage({
    viewport: { width: 1360, height: 900 },
  });
  const actionTimeoutMs = 12_000;
  page.setDefaultTimeout(actionTimeoutMs);
  const errors: string[] = [];
  let delayedRead:
    | {
        started: ReturnType<typeof deferred<void>>;
        release: ReturnType<typeof deferred<void>>;
      }
    | undefined;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    async (operation: string, ...args: unknown[]) => {
      if (operation === "setDialogLanguage") return;
      if (
        operation === "read" &&
        args[0] === session.id &&
        args[1] === "notes.txt" &&
        delayedRead
      ) {
        const hold = delayedRead;
        hold.started.resolve();
        await hold.release.promise;
      }
      const handler: unknown = Reflect.get(service.api, operation);
      assert(
        Object.hasOwn(service.api, operation) && typeof handler === "function",
      );
      return Reflect.apply(handler, service.api, args);
    },
  );
  await page.addInitScript(
    ({ session }) => {
      if (!localStorage.getItem("current")) {
        localStorage.setItem("grove.locale", "ja");
        localStorage.setItem("current", JSON.stringify(session));
        localStorage.setItem("editing", "true");
      }
      const invoke: Window["grove"]["invoke"] = Reflect.get(window, "invoke");
      window.grove = { invoke, on: () => () => {} };
    },
    { session: session.id },
  );
  await page.goto(
    pathToFileURL(join(import.meta.dirname, "../dist/index.html")).href,
  );
  const files = page.getByRole("region", { name: "ファイル一覧" });
  const bookmarks = page.getByRole("region", { name: "ブックマーク" });
  const open = (path: string) =>
    files.getByRole("button", { name: path, exact: true }).click();
  const lineBookmark = (name: string) =>
    bookmarks.getByRole("button", { name, exact: true });
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  const mark = editor.locator(".gc-line-bookmark");
  const line = (text: string) =>
    editor.locator(".view-line").getByText(text, { exact: true });
  const activeLine = (number: number) =>
    editor
      .locator(".line-numbers.active-line-number")
      .filter({ hasText: new RegExp(`^${number}$`) });
  const addLine = page.getByRole("button", {
    name: "現在行をブックマーク",
    exact: true,
  });
  const other = async () => {
    await open("other.txt");
    await line("別ファイル").waitFor();
  };
  const leaveFromFirstLine = async () => {
    await page.keyboard.press("Control+Home");
    await activeLine(1).waitFor();
    await other();
  };

  await open("notes.txt");
  await line("目印").click();
  await lineBookmark("ブックマークに追加 · notes.txt").click();
  await lineBookmark("notes.txt").waitFor();
  await lineBookmark("ブックマーク 1").click();
  await addLine.press("Enter");
  const original = lineBookmark("notes.txt:2");
  await original.waitFor();
  await mark.waitFor();
  await line("準備").click();
  await leaveFromFirstLine();
  await original.press("Enter");
  await activeLine(2).waitFor();
  await editor.locator(".monaco-editor.focused").waitFor();

  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("下書きの追記\n");
  await page.getByText("未保存・下書きあり", { exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "下書きを復元", exact: true }).click();
  await original.press("Enter");
  await activeLine(3).waitFor();
  await mark.waitFor();

  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.insertText("目印");
  await original.press("Enter");
  await activeLine(3).waitFor();
  assert.equal(readFileSync(worktreeFile, "utf8"), "準備\n目印\n後片付け\n");
  await page.keyboard.press("Control+s");
  const moved = lineBookmark("notes.txt:3");
  await moved.waitFor();
  await leaveFromFirstLine();
  await moved.press("Enter");
  await activeLine(3).waitFor();

  await page.keyboard.press("End");
  await page.keyboard.insertText("を更新");
  await line("目印を更新").waitFor();
  await page.keyboard.press("Control+s");
  await page.getByText("保存済み", { exact: true }).waitFor();
  await leaveFromFirstLine();
  await moved.press("Enter");
  await activeLine(3).waitFor();
  await mark.waitFor();
  assert.equal(
    readFileSync(worktreeFile, "utf8"),
    "目印\n準備\n目印を更新\n後片付け\n",
  );

  await lineBookmark("行ブックマークの名前を変更 · notes.txt:3").press("Enter");
  const name = bookmarks.getByRole("textbox", { name: "ブックマーク名" });
  await name.fill("処理を確認");
  await name.press("Enter");
  const named = lineBookmark("処理を確認 · notes.txt:3");
  await named.waitFor();
  await lineBookmark("ブックマークを解除 · notes.txt").press("Enter");
  await lineBookmark("notes.txt").waitFor({ state: "detached" });
  await named.waitFor();
  const screenshots = process.env.GROVE_LINE_BOOKMARK_SCREENSHOTS;
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

  await other();
  writeFileSync(worktreeFile, "追記\n目印\n準備\n目印を更新\n後片付け\n");
  await page.reload();
  await open("notes.txt");
  await line("追記").click();
  await named.press("Enter");
  await page
    .getByRole("alert")
    .filter({ hasText: "ブックマークの行を確認できません" })
    .waitFor();
  await activeLine(1).waitFor();

  await other();
  writeFileSync(worktreeFile, "変更\n準備\n目印を更新\n片付け\n目印を更新\n");
  await page.reload();
  await open("notes.txt");
  await line("変更").click();
  await activeLine(1).waitFor();
  await named.press("Enter");
  await page
    .getByRole("alert")
    .filter({ hasText: "ブックマークの行を確認できません" })
    .waitFor();
  await activeLine(1).waitFor();

  const sessions = page.getByRole("region", { name: "セッション一覧" });
  await sessions.getByRole("button", { name: /行ブックマークの分離/ }).click();
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await open("notes.txt");
  await line("目印").waitFor();
  assert.equal(await named.count(), 0);

  // An edited draft contains a copy of the entire previously bookmarked file.
  await line("目印").click();
  await addLine.press("Enter");
  await original.waitFor();
  await line("目印").click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("を更新");
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("準備\n目印\n後片付け\n");
  await page.getByText("未保存・下書きあり", { exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "下書きを復元", exact: true }).click();
  await original.press("Enter");
  await activeLine(2).waitFor();
  await mark.waitFor();

  // Persist the file but abort the independent IndexedDB position update.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let lineWrites = 0;
    IDBObjectStore.prototype.put = function (
      value: unknown,
      key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key);
      if (
        this.transaction.db.name === "grove-file-bookmarks" &&
        Array.isArray(key) &&
        key[1] === "lines" &&
        ++lineWrites === 2
      ) {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return request;
    };
  });
  await page.keyboard.press("Control+s");
  await page
    .getByRole("alert")
    .filter({ hasText: "行ブックマークの位置を確定できません" })
    .waitFor();
  assert.equal(
    readFileSync(join(otherSession.cwd, "notes.txt"), "utf8"),
    "準備\n目印を更新\n後片付け\n準備\n目印\n後片付け\n",
  );
  await page.reload();
  await line("準備").first().click();
  await original.press("Enter");
  await activeLine(2).waitFor();
  await mark.waitFor();

  await sessions.getByRole("button", { name: /行ブックマークの確認/ }).click();
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await named.waitFor();
  await other();
  writeFileSync(worktreeFile, "目印\n準備\n目印を更新\n後片付け\n");

  await page.setViewportSize({ width: 760, height: 640 });
  await page.getByTestId("settings").click();
  await page.getByLabel("言語 / Language", { exact: true }).selectOption("en");
  await page.waitForFunction(() => document.documentElement.lang === "en");
  const englishBookmarks = page.getByRole("region", { name: "Bookmarks" });
  const englishNamed = englishBookmarks.getByRole("button", {
    name: "処理を確認 · notes.txt:3",
    exact: true,
  });
  await englishNamed.press("Enter");
  await activeLine(3).waitFor();
  const englishAdd = page.getByRole("button", {
    name: "Bookmark current line",
    exact: true,
  });
  await englishAdd.waitFor();
  if (screenshots) await page.screenshot({ path: `${screenshots}-en.png` });

  await page.keyboard.press("Control+Home");
  await activeLine(1).waitFor();
  await page
    .getByRole("region", { name: "Files" })
    .getByRole("button", { name: "other.txt", exact: true })
    .click();
  await line("別ファイル").waitFor();
  const waitingForFile = {
    started: deferred<void>(),
    release: deferred<void>(),
  };
  delayedRead = waitingForFile;
  await englishNamed.press("Enter");
  try {
    await page.getByText("Loading…", { exact: true }).waitFor();
    const deadline = AbortSignal.timeout(actionTimeoutMs);
    await Promise.race([
      waitingForFile.started.promise,
      new Promise<void>((_resolve, reject) => {
        deadline.addEventListener("abort", () => reject(deadline.reason), {
          once: true,
        });
      }),
    ]);
    await englishBookmarks
      .getByRole("button", {
        name: "Remove line bookmark · 処理を確認 · notes.txt:3",
      })
      .press("Enter");
    await englishNamed.waitFor({ state: "detached" });
  } finally {
    delayedRead = undefined;
    waitingForFile.release.resolve();
  }
  const disclosure = englishBookmarks.getByRole("button", {
    name: "Bookmarks",
    exact: true,
  });
  await line("目印を更新").waitFor();
  await activeLine(1).waitFor();
  await disclosure.and(page.locator(":focus")).waitFor();
  assert.equal(await mark.count(), 0);
  await englishAdd.press("Enter");
  await englishBookmarks
    .getByRole("button", { name: "notes.txt:1", exact: true })
    .waitFor();
  await page.reload();
  await englishBookmarks
    .getByRole("button", { name: "notes.txt:1", exact: true })
    .waitFor();
  assert.equal(await englishNamed.count(), 0);
  assert.deepEqual(errors, []);
  logger.info(
    "OK: 行ブックマークを登録・命名・解除し、未保存、保存、再開、重複、セッション分離、ファイルブックマークとの併存を確認",
  );
} finally {
  await browser.close();
  service.store.db.close();
  rmSync(scratch, { force: true, recursive: true });
}
