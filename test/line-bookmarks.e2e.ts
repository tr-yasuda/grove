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
  writeFileSync(join(repo, "blank-before.txt"), "先頭\n\n最終行");
  writeFileSync(join(repo, "blank-last.txt"), "先頭\n\n");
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
  let delayedLocationCheck:
    | {
        started: ReturnType<typeof deferred<void>>;
        release: ReturnType<typeof deferred<void>>;
      }
    | undefined;
  let writeFault: "full" | "acknowledgement" | "unknown" | undefined;
  let failReadBack = false;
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
        operation === "readWorktreeLocation" &&
        delayedLocationCheck &&
        args[0] !== null &&
        typeof args[0] === "object" &&
        Reflect.get(args[0], "session") === session.id
      ) {
        const hold = delayedLocationCheck;
        hold.started.resolve();
        await hold.release.promise;
      }
      if (
        operation === "readEditorText" &&
        args[0] === session.id &&
        args[1] === "notes.txt" &&
        delayedRead
      ) {
        const hold = delayedRead;
        hold.started.resolve();
        await hold.release.promise;
      }
      if (operation === "read" && failReadBack) {
        failReadBack = false;
        throw Error("read-back acknowledgement lost");
      }
      const fault = operation === "write" ? writeFault : undefined;
      if (fault) writeFault = undefined;
      if (fault === "full") throw Error("ENOSPC");
      const handler: unknown = Reflect.get(service.api, operation);
      assert(
        Object.hasOwn(service.api, operation) && typeof handler === "function",
      );
      const reply: unknown = await Reflect.apply(handler, service.api, args);
      if (fault === "acknowledgement")
        throw Error("fsync acknowledgement lost");
      if (fault === "unknown") {
        failReadBack = true;
        throw Error("write acknowledgement lost");
      }
      return reply;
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
  const sessions = page.getByRole("region", { name: "セッション一覧" });
  async function openHistory() {
    await page
      .getByRole("button", { name: "最近開いたファイル", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "最近開いたファイル", exact: true })
      .getByRole("button", { name: "最近の位置", exact: true })
      .click();
    return page.getByRole("dialog", { name: "最近の位置", exact: true });
  }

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
  const history = await openHistory();
  await history
    .getByRole("button", { name: /notes\.txt.*2 行.*1 列/ })
    .waitFor();
  await page.keyboard.press("Escape");

  const pendingLocationCheck = {
    started: deferred<void>(),
    release: deferred<void>(),
  };
  delayedLocationCheck = pendingLocationCheck;
  await original.press("Enter");
  try {
    const deadline = AbortSignal.timeout(actionTimeoutMs);
    await Promise.race([
      pendingLocationCheck.started.promise,
      new Promise<void>((_resolve, reject) => {
        deadline.addEventListener("abort", () => reject(deadline.reason), {
          once: true,
        });
      }),
    ]);
    await sessions
      .getByRole("button", { name: /行ブックマークの分離/ })
      .click();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await other();
    await line("別ファイル").click();
    await page.keyboard.press("End");
    await page.keyboard.insertText("を編集");
    await page.keyboard.press("Control+s");
    await page.getByText("保存済み", { exact: true }).waitFor();
    const historyB = await openHistory();
    await historyB.getByRole("button", { name: /other\.txt.*1 行/ }).waitFor();
    await page.keyboard.press("Escape");
  } finally {
    delayedLocationCheck = undefined;
    pendingLocationCheck.release.resolve();
  }
  await sessions.getByRole("button", { name: /行ブックマークの確認/ }).click();
  await original.press("Enter");
  await activeLine(2).waitFor();

  let releaseList = deferred<void>();
  await page.exposeFunction("holdBookmarkList", () => releaseList.promise);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("grove-test-hold-bookmarks")) return;
    sessionStorage.removeItem("grove-test-hold-bookmarks");
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, version) {
      const request = open.call(this, name, version);
      if (name === "grove-file-bookmarks") {
        request.addEventListener(
          "success",
          (event) => {
            event.stopImmediatePropagation();
            const hold: () => Promise<void> = Reflect.get(
              window,
              "holdBookmarkList",
            );
            void hold().then(() => request.onsuccess?.call(request, event));
          },
          { capture: true, once: true },
        );
      }
      return request;
    };
  });
  await other();
  await page.evaluate(() =>
    sessionStorage.setItem("grove-test-hold-bookmarks", "1"),
  );
  try {
    await page.reload();
    await open("notes.txt");
    await page
      .getByText("行ブックマークを読み込み中…", { exact: true })
      .waitFor();
    await page
      .locator(".gc-file-host .view-line")
      .filter({ hasText: "準備" })
      .click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.insertText("待機中には入力しない\n");
    await page.keyboard.press("Control+s");
    assert.equal(
      await page.getByText("待機中には入力しない", { exact: true }).count(),
      0,
    );
    assert.equal(readFileSync(worktreeFile, "utf8"), "準備\n目印\n後片付け\n");
    await page
      .getByText(
        "読み込み前に編集すると、登録した行を追跡できないことがあります。",
        { exact: true },
      )
      .waitFor();
    await page
      .getByRole("button", { name: "ブックマークを待たずに編集", exact: true })
      .click();
    await line("準備").click();
    await page.keyboard.press("Home");
    await page.keyboard.insertText("仮");
    await line("仮準備").waitFor();
    await page.keyboard.press("Backspace");
    await line("準備").waitFor();
  } finally {
    releaseList.resolve();
  }
  await original.press("Enter");
  await activeLine(2).waitFor();
  await mark.waitFor();
  await page.keyboard.press("Control+s");
  await page.getByText("保存済み", { exact: true }).waitFor();

  const digestStarted = deferred<void>();
  const releaseDigest = deferred<void>();
  await page.exposeFunction("holdBookmarkDigest", () => {
    digestStarted.resolve();
    return releaseDigest.promise;
  });
  await other();
  await page.evaluate(
    (expected) => {
      const digest = SubtleCrypto.prototype.digest;
      SubtleCrypto.prototype.digest = async function (algorithm, input) {
        if (
          input instanceof Uint8Array &&
          new TextDecoder().decode(input) === expected
        ) {
          SubtleCrypto.prototype.digest = digest;
          const hold: () => Promise<void> = Reflect.get(
            window,
            "holdBookmarkDigest",
          );
          await hold();
        }
        return digest.call(this, algorithm, input);
      };
    },
    readFileSync(worktreeFile, "utf8"),
  );
  try {
    await open("notes.txt");
    await line("準備").click();
    const deadline = AbortSignal.timeout(actionTimeoutMs);
    await Promise.race([
      digestStarted.promise,
      new Promise<void>((_resolve, reject) => {
        deadline.addEventListener("abort", () => reject(deadline.reason), {
          once: true,
        });
      }),
    ]);
    assert.equal(await mark.count(), 0);
    await page.keyboard.press("Control+Home");
    await page.keyboard.insertText("照合中の追記\n");
    await page.getByText("未保存・下書きあり", { exact: true }).waitFor();
    await page.reload();
    await page
      .getByRole("button", { name: "下書きを復元", exact: true })
      .click();
  } finally {
    releaseDigest.resolve();
  }
  await mark.waitFor();
  await original.press("Enter");
  await activeLine(3).waitFor();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Backspace");
  await line("準備").waitFor();

  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("下書きの追記\n");
  await page.getByText("未保存・下書きあり", { exact: true }).waitFor();
  releaseList = deferred<void>();
  await page.evaluate(() =>
    sessionStorage.setItem("grove-test-hold-bookmarks", "1"),
  );
  try {
    await page.reload();
    await page
      .getByRole("button", { name: "下書きを復元", exact: true })
      .click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.insertText("一覧読込中の追記\n");
  } finally {
    releaseList.resolve();
  }
  await mark.waitFor();
  await original.press("Enter");
  await activeLine(4).waitFor();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Backspace");
  await line("準備").waitFor();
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

  writeFault = "full";
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("失敗する保存\n");
  await page.keyboard.press("Control+s");
  await page.getByRole("alert").filter({ hasText: "空き容量が不足" }).waitFor();
  await page.getByText("未保存・下書きあり", { exact: true }).waitFor();
  await page.reload();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "下書きを破棄", exact: true }).click();
  await original.press("Enter");
  await activeLine(2).waitFor();
  await mark.waitFor();

  writeFault = "unknown";
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("応答不明の保存\n");
  await page.keyboard.press("Control+s");
  await page
    .getByRole("alert")
    .filter({ hasText: "write acknowledgement lost" })
    .waitFor();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("次の保存は拒否\n");
  await page.keyboard.press("Control+s");
  const rejected = page
    .getByRole("alert")
    .filter({ hasText: "ファイルが外部で変更されました" });
  await rejected.waitFor();
  await page.getByText("未保存・下書きあり", { exact: true }).waitFor();
  await page.reload();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "下書きを破棄", exact: true }).click();
  await original.press("Enter");
  await activeLine(3).waitFor();

  writeFault = "acknowledgement";
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("確定前の保存\n");
  await page.keyboard.press("Control+s");
  const saveWarning = page.getByText(/永続化を確認できませんでした/);
  await saveWarning.waitFor();
  await page.getByText("保存済み", { exact: true }).waitFor();
  await page.keyboard.insertText("確定する保存\n");
  await page.keyboard.press("Control+s");
  await page.getByText("保存済み", { exact: true }).waitFor();
  await saveWarning.waitFor({ state: "detached" });
  await lineBookmark("notes.txt:5").waitFor();

  await sessions.getByRole("button", { name: /行ブックマークの確認/ }).click();
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await named.waitFor();
  await other();
  writeFileSync(worktreeFile, "目印\n準備\n目印を更新\n後片付け\n");

  await open("blank-before.txt");
  await line("先頭").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await addLine.press("Enter");
  await lineBookmark("blank-before.txt:2").waitFor();
  await line("最終行").click();
  await page.keyboard.press("Control+Shift+k");
  await line("最終行").waitFor({ state: "detached" });
  await mark.waitFor();
  await page.keyboard.press("Control+z");
  await line("最終行").waitFor();
  await line("先頭").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Backspace");
  await mark.waitFor({ state: "detached" });
  await page.keyboard.press("Control+z");
  await mark.waitFor();
  await lineBookmark("行ブックマークを解除 · blank-before.txt:2").press(
    "Enter",
  );
  await lineBookmark("blank-before.txt:2").waitFor({ state: "detached" });

  await open("blank-last.txt");
  await line("先頭").click();
  await page.keyboard.press("Control+End");
  await addLine.press("Enter");
  await lineBookmark("blank-last.txt:3").waitFor();
  await mark.waitFor();
  await line("先頭").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+Shift+k");
  await mark.waitFor({ state: "detached" });
  await page.keyboard.press("Control+z");
  await mark.waitFor();
  await lineBookmark("行ブックマークを解除 · blank-last.txt:3").press("Enter");
  await lineBookmark("blank-last.txt:3").waitFor({ state: "detached" });
  await other();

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
