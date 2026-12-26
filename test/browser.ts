import { inspectToolbar } from "./toolbar-journey.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { launchChromium } from "./chromium.ts";
import { generateCoverage, inspectCoverage } from "./coverage-journey.ts";
import { generateJUnitReport, inspectJUnitReport } from "./junit-journey.ts";
// The renderer, git, SQLite and Service are real. The bridge replaces Electron
// IPC, native picker and PTY. The child process is the offline protocol fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { type Browser, type Locator, type Page } from "playwright";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";

const fixture = join(import.meta.dirname, "fixtures");
accessSync(join(fixture, "codex"), constants.X_OK);
const scratch = mkdtempSync(join(tmpdir(), "grove-browser-"));
const repo = join(
  scratch,
  "test-project-with-a-long-name-for-toolbar-layout-and-keyboard-navigation",
);
process.env.ADE_WORKTREES = join(scratch, "trees");
process.env.PATH = fixture + delimiter + process.env.PATH;
process.env.GROVE_FAKE = "1";
const db = join(scratch, "session.sqlite");
declare global {
  interface Window {
    signal: (sessionId: string) => void;
    invoke: Window["grove"]["invoke"];
  }
}
let browser: Browser | undefined;
let currentPage: Page | undefined;
let service: Service | undefined;
const ACTION_TIMEOUT_MS = 15_000;
const CONSOLE_PREVIEW_CHARS = 500;
const ERROR_PREVIEW_CHARS = 1_300;

try {
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "main.ts"), "// Initial file\n");
  writeFileSync(
    join(repo, "example.md"),
    "# Grove Preview\n\n<!--" +
      "x".repeat(1_500_000) +
      "-->\n\n## End of preview",
  );
  writeFileSync(join(repo, ".gitignore"), "/coverage/\n/junit-results/\n");
  git("add", "main.ts", "example.md", ".gitignore");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  browser = await launchChromium();
  const page = await browser.newPage({
    viewport: { width: 1536, height: 960 },
  });
  currentPage = page;
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type()))
      logger.warn(msg.text().slice(0, CONSOLE_PREVIEW_CHARS));
  });
  const notify = (id: string) => {
    void page.evaluate((sid) => window.signal(sid), id).catch(() => {});
  };
  service = new Service(db, notify);
  let delayedWriteReceipt: Promise<void> | undefined;
  let simulateFullDisk = false;
  let saveAttempts = 0;
  let lostResponse: "write" | "read" | undefined;
  let bookmarkInspectionFailure = false;
  await page.exposeFunction(
    "invoke",
    async (key: string, ...args: unknown[]) => {
      if (key === "choose") return repo;
      if (key === "inspect" && bookmarkInspectionFailure)
        throw new Error("File list unavailable");
      if (key === "write") {
        saveAttempts++;
        if (simulateFullDisk) throw new Error("ENOSPC");
      }
      if (key === "terminal" || key === "input") return;
      assert(service && Object.hasOwn(service.api, key), key);
      const operation: unknown = Reflect.get(service.api, key);

      if (typeof operation !== "function")
        throw Error("Unknown test operation");
      const result: unknown = await Reflect.apply(operation, service.api, args);
      if (key === lostResponse) {
        lostResponse = key === "write" ? "read" : undefined;
        throw new Error("Lost file response");
      }
      if (key === "write") await delayedWriteReceipt;
      return result;
    },
  );
  await page.addInitScript(() => {
    const listeners = new Set<(id: string, data?: string) => void>();
    window.signal = (id) => {
      for (const f of listeners) f(id);
    };
    window.grove = {
      invoke: window.invoke,
      on(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };
  });
  const el = (id: string) => page.getByTestId(id).first();
  const waitText = async (locator: Locator, pattern: string | RegExp) => {
    await locator.filter({ hasText: pattern }).waitFor({ state: "visible" });
  };
  let allowLanguageService!: () => void;
  const languageServiceGate = new Promise<void>((resolve) => {
    allowLanguageService = resolve;
  });
  await page.route("**/tsMode-*.js", async (route) => {
    await languageServiceGate;
    await route.continue();
  });
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  assert.equal(await page.locator("html").getAttribute("lang"), "ja");
  await el("repo").waitFor();
  await page.keyboard.press("Escape");
  const worktreeSearch = page.getByRole("dialog", {
    name: "作業ツリー内を検索",
  });
  const noSearchSession = worktreeSearch.getByText(
    "作業ツリーを検索するにはセッションを開いてください。",
  );
  await page.getByRole("button", { name: /すべてを検索/ }).click();
  await page.getByRole("button", { name: "作業ツリー内を検索" }).click();
  await noSearchSession.waitFor();
  await page.keyboard.press("Escape");
  await worktreeSearch.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+Shift+p");
  const commands = page.getByRole("combobox", { name: "コマンドパレット" });
  await commands.fill("作業ツリー内を検索");
  await page.getByRole("option", { name: /作業ツリー内を検索/ }).click();
  await noSearchSession.waitFor();
  await worktreeSearch.getByRole("button", { name: "新規セッション" }).click();
  // Fail between checkout and registration, then recover using the same UI
  // and real SQLite and Git state after reloading the renderer.
  const failRegistration =
    "CREATE TEMP TRIGGER fail_registration BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'registration fault'); END";
  service.store.db.exec(failRegistration);
  await el("repo").fill(repo);
  await el("create").click();
  const recoveryButton = page.getByRole("button", {
    name: "作業ツリーから復旧",
    exact: true,
  });
  await recoveryButton.waitFor();
  const [reserved] = service.api.pendingSessions();
  assert.ok(reserved);
  service.store.db.exec("DROP TRIGGER fail_registration");
  await page.reload();
  await recoveryButton.click();
  await el("prompt").waitFor();
  assert.equal(service.api.list()[0]?.cwd, reserved.cwd);
  assert.equal(service.api.pendingSessions().length, 0);
  await inspectToolbar(page, "ja");
  try {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await el("search").fill("main.ts");
    await waitText(page.locator(".palette .selected"), /main\.ts/);
    await page.keyboard.press("Enter");
    await waitText(
      page.locator(".gc-file-host .view-line").first(),
      /Initial\s+file/,
    );
    await page.locator(".gc-file-host .view-line").first().click();
    const outlineShortcut =
      process.platform === "darwin" ? "Meta+Shift+O" : "Control+Shift+O";
    const waiting = page.getByText("構造を読み込み中…", { exact: true });
    await page.keyboard.press(outlineShortcut);
    await waiting.waitFor();
    await page.keyboard.press("Escape");
    await waiting.waitFor({ state: "hidden" });
    await page
      .locator(".gc-file-host :focus")
      .first()
      .waitFor({ state: "attached" });
    await page.keyboard.press(outlineShortcut);
    await waiting.waitFor();
  } finally {
    allowLanguageService();
  }
  const firstOutline = page.locator(".quick-input-widget");
  await firstOutline
    .getByRole("option", { name: "エディター シンボルがありません" })
    .waitFor();
  await page.keyboard.press("Escape");
  await firstOutline.waitFor({ state: "hidden" });
  generateCoverage(join(scratch, "coverage-fixture"), reserved.cwd);
  await inspectCoverage(page, "ja");
  generateJUnitReport(join(scratch, "junit-fixture"), reserved.cwd);
  await inspectJUnitReport(page, "ja", reserved.cwd);
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await el("search").fill("example.md");
  await waitText(page.locator(".palette .selected"), /example\.md/);
  await page.keyboard.press("Enter");
  const preview = page.getByRole("button", { name: "プレビュー", exact: true });
  await preview.click();
  await page.getByRole("heading", { name: "Grove Preview" }).waitFor();
  await page.getByRole("heading", { name: "End of preview" }).waitFor();
  const plugins = page.getByRole("button", { name: "プラグイン", exact: true });
  await plugins.click();
  await page.getByRole("button", { name: "このプロジェクトで無効化" }).click();
  await page
    .getByRole("button", { name: "このプロジェクトで有効化" })
    .waitFor();
  await page.keyboard.press("Escape");
  assert.equal(
    await page.getByRole("heading", { name: "Grove Preview" }).count(),
    0,
  );
  assert.equal(await preview.count(), 0);
  await plugins.click();
  await page.getByRole("button", { name: "このプロジェクトで有効化" }).click();
  await page
    .getByRole("button", { name: "このプロジェクトで無効化" })
    .waitFor();
  await page.keyboard.press("Escape");
  await preview.waitFor();
  await page.getByRole("button", { name: /^変更 \d/ }).click();
  await el("prompt").fill("挨拶のファイルを作ってください");
  await el("send").click();
  await waitText(el("state"), /^完了$/);
  await el("change").click();
  const line = page.locator(".modified .view-lines .view-line").first();
  await waitText(line, /Hi/);
  assert.equal(
    await page.evaluate(() => Reflect.get(globalThis, "_VSCODE_NLS_LANGUAGE")),
    "ja",
  );
  await page.evaluate(() => {
    document.addEventListener("focusin", (event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("dialog") &&
        !document.body.dataset.firstDialogFocus
      )
        document.body.dataset.firstDialogFocus =
          target.dataset.testid || target.tagName;
    });
  });
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await el("search").waitFor();
  assert.equal(
    await page.locator("body").getAttribute("data-first-dialog-focus"),
    "search",
  );
  await el("search").fill("ビルド");
  await waitText(page.locator(".palette .selected"), /ビルド・テスト/);
  await page.keyboard.press("Escape");
  await line.click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Alt+c");
  const note = "正式な挨拶に変更してください";
  await page.locator("#gc-comment").fill(note);
  await page.reload();
  await page.locator("#gc-comment").waitFor();
  assert.equal(await page.locator("#gc-comment").inputValue(), note);
  await page.locator("#gc-comment").focus();
  await page.keyboard.press("Control+Enter");
  await waitText(el("note"), note);
  const [{ id }] = service.api.list();
  const [anchor] = service.api.detail(id).notes;
  assert.equal(anchor.side, "new");
  assert.equal(anchor.start, 1);
  assert.equal(anchor.end, 1);
  assert.match(anchor.code, /Hi/);
  if (process.env.GROVE_SCREENSHOT)
    await page.screenshot({ path: process.env.GROVE_SCREENSHOT });
  const markReviewed = page.getByRole("button", {
    name: "この版をレビュー済みにする",
  });
  const allChanges = page.getByRole("button", {
    name: "すべての変更",
    exact: true,
  });
  const refreshChanges = page.getByTitle("変更を再読み込み", { exact: true });
  const comparisonBase = page.getByLabel("比較元", { exact: true });
  const originalLines = page.locator(".original .view-lines").first();
  const sinceReview = page.getByRole("button", { name: "前回レビュー以降" });
  assert.equal(await sinceReview.count(), 0);
  await markReviewed.click();
  await sinceReview.focus();
  await page.keyboard.press("Enter");
  await page
    .getByText("選択した2つの版に差分はありません", { exact: true })
    .waitFor();
  await allChanges.click();
  await waitText(line, /Hi/);
  const receivedReviewLog = join(scratch, "review-receipts.jsonl");
  const reviewReceipts = () =>
    readFileSync(receivedReviewLog, "utf8").trim().split("\n");
  process.env.GROVE_FIXTURE_REVIEW_LOG = receivedReviewLog;
  process.env.GROVE_FIXTURE_DISCONNECT_REVIEW = "1";
  await page.getByRole("button", { name: "修正を依頼 · 1" }).click();
  await waitText(el("state"), /^失敗$/);
  await waitText(el("note"), /送信結果不明/);
  const [firstReceipt] = reviewReceipts();
  assert.ok(firstReceipt.includes(note));
  assert.equal(reviewReceipts().length, 1);
  delete process.env.GROVE_FIXTURE_DISCONNECT_REVIEW;

  service.store.db.close();
  service = new Service(db, notify);
  await page.reload();
  await waitText(el("state"), /^失敗$/);
  await waitText(el("note"), /送信結果不明/);
  await waitText(el("note"), note);
  await waitText(page.locator(".stream article.user strong"), /修正依頼/);
  await waitText(line, /Hi/);
  assert.equal(await service.api.read(id, "hello.ts"), anchor.code + "\n");
  assert.equal(service.tasks.size, 0);
  assert.deepEqual(reviewReceipts(), [firstReceipt]);
  const confirmResend = page.getByRole("button", { name: "再送を確認 · 1" });
  await confirmResend.focus();
  if (process.env.GROVE_REVIEW_RECOVERY_SCREENSHOT)
    await page.screenshot({
      path: process.env.GROVE_REVIEW_RECOVERY_SCREENSHOT,
    });
  const cancellation = page.waitForEvent("dialog");
  const openConfirmation = page.keyboard.press("Enter");
  const cancelled = await cancellation;
  assert.match(cancelled.message(), /履歴と差分/);
  await cancelled.dismiss();
  await openConfirmation;
  await waitText(el("note"), /送信結果不明/);
  assert(
    await confirmResend.evaluate((button) => document.activeElement === button),
  );
  assert.equal(service.tasks.size, 0);
  assert.deepEqual(reviewReceipts(), [firstReceipt]);
  page.once("dialog", (dialog) => dialog.accept());
  await page.keyboard.press("Enter");
  await waitText(line, /world!/);
  const comparisonTarget = page.getByLabel("比較先", { exact: true });
  await comparisonTarget.selectOption(anchor.target);
  await sinceReview.click();
  assert.equal(await comparisonTarget.inputValue(), "");
  await refreshChanges.click();
  assert.equal(await comparisonBase.inputValue(), anchor.target);
  await waitText(originalLines, /Hi/);
  if (process.env.GROVE_COMPARE)
    await page.screenshot({ path: process.env.GROVE_COMPARE });
  await comparisonBase.selectOption("");
  await comparisonBase.selectOption(anchor.target);
  await waitText(originalLines, /Hi/);
  await page.getByTitle("統合表示", { exact: true }).click();
  await page
    .locator(".monaco-diff-editor:not(.side-by-side) .view-lines.line-delete")
    .waitFor();
  await page.getByTitle("左右に並べる", { exact: true }).click();
  await waitText(line, /world!/);
  await waitText(el("state"), /^完了$/);
  assert(service.api.detail(id).notes[0].sent > 0);
  assert.equal(await page.locator(".stream article.user strong").count(), 2);
  assert.deepEqual(reviewReceipts(), [firstReceipt, firstReceipt]);
  delete process.env.GROVE_FIXTURE_REVIEW_LOG;
  service.store.db.close();
  service = new Service(db, notify);
  await page.reload();
  await page.setViewportSize({ width: 1020, height: 660 });
  await sinceReview.click();
  await waitText(originalLines, /Hi/);
  const mainFile = join(reserved.cwd, "main.ts");
  writeFileSync(mainFile, "// External edit\n");
  await markReviewed.click();
  await refreshChanges.click();
  await waitText(line, /External/);
  assert.deepEqual(
    await page
      .getByTestId("change")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("title"))),
    ["main.ts"],
  );
  writeFileSync(mainFile, "// Initial file\n");
  await refreshChanges.click();
  await page
    .getByText("選択した2つの版に差分はありません", { exact: true })
    .waitFor();
  await page.setViewportSize({ width: 1536, height: 960 });
  await allChanges.click();
  assert.equal(await comparisonBase.inputValue(), "");
  await page.getByRole("button", { name: /^レビュー 1/ }).click();
  await waitText(el("state"), /^完了$/);
  await waitText(el("note"), note);
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await el("search").fill("hllts");
  await waitText(page.locator(".palette .selected"), /ファイル\s*hello\.ts/);
  await page.keyboard.press("Enter");
  await el("search").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "保存", exact: true }).waitFor();
  const editorLine = page.locator(".grove-code .view-lines .view-line").first();
  await waitText(editorLine, /world!/);
  // The model renders while its IndexedDB draft is being checked read-only.
  await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
  await editorLine.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" // local edit");
  await waitText(page.locator(".gc-bar"), /未保存/);
  const previousAttempts = saveAttempts;
  simulateFullDisk = true;
  await page.keyboard.press("Control+s");
  await waitText(page.locator(".gc-error"), /空き容量/);
  await waitText(page.locator(".gc-bar"), /未保存・下書きあり/);
  assert.doesNotMatch(await service.api.read(id, "hello.ts"), /local edit/);
  assert.equal(saveAttempts, previousAttempts + 1);
  simulateFullDisk = false;
  await waitText(page.locator(".gc-bar"), /未保存/);
  await page.keyboard.press("Control+s");
  await waitText(page.locator(".gc-bar"), /保存済み/);
  const savedEdit = await service.api.read(id, "hello.ts");
  assert.match(savedEdit, /local edit/);
  assert.equal(saveAttempts, previousAttempts + 2);

  // Lose the IPC acknowledgement after disk commit. Undo must survive even
  // when it returns the editor to the previously clean version.
  let releaseWrite!: () => void;
  delayedWriteReceipt = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });
  await editorLine.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("pending");
  await page.keyboard.press("Control+s");
  await waitText(page.locator(".gc-bar"), /保存中/);
  await page.keyboard.press("Control+z");
  await page.getByTitle("main.ts", { exact: true }).click();
  await waitText(page.locator(".toast"), /保存が完了してから/);
  await waitText(page.locator(".gc-bar"), /未保存・下書きあり/);
  assert.match(await service.api.read(id, "hello.ts"), /pending/);
  await page.reload();
  releaseWrite();
  delayedWriteReceipt = undefined;
  await page.getByRole("button", { name: "下書きを復元" }).click();
  await waitText(page.locator(".gc-bar"), /未保存/);
  await page.keyboard.press("Control+s");
  await waitText(page.locator(".gc-bar"), /保存済み/);
  assert.equal(await service.api.read(id, "hello.ts"), savedEdit);
  // Both the write receipt and the read-back fail after the rename.
  lostResponse = "write";
  await editorLine.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("uncertain");
  await page.keyboard.press("Control+s");
  await waitText(page.locator(".gc-error"), /Lost file response/);
  assert.equal(lostResponse, undefined);
  await page.keyboard.press("Control+z");
  await waitText(page.locator(".gc-bar"), /未保存・下書きあり/);
  assert.match(await service.api.read(id, "hello.ts"), /uncertain/);
  await page.reload();
  await page.getByRole("button", { name: "下書きを復元" }).click();
  await page.keyboard.press("Control+s");
  await waitText(page.locator(".gc-bar"), /保存済み/);
  assert.equal(await service.api.read(id, "hello.ts"), savedEdit);
  await editorLine.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("function findSummary() { return 42; }");
  await page.keyboard.press("Control+Home");
  await page.getByRole("button", { name: "ファイル構造", exact: true }).click();
  const outline = page.locator(".quick-input-widget");
  await outline.getByRole("textbox").waitFor();
  await page.keyboard.insertText("findSummary");
  await outline
    .getByRole("option", { name: /greeting/ })
    .waitFor({ state: "hidden" });
  await outline.getByRole("option", { name: /findSummary/ }).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await outline.waitFor({ state: "hidden" });
  await waitText(page.locator(".gc-host .active-line-number"), /^2$/);
  await page
    .locator('.gc-host [role="textbox"]:focus')
    .waitFor({ state: "attached" });
  assert.equal(await service.api.read(id, "hello.ts"), savedEdit);
  await page.keyboard.press("Control+Shift+End");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+s");
  await waitText(page.locator(".gc-bar"), /保存済み/);
  assert.equal(await service.api.read(id, "hello.ts"), savedEdit);
  assert.equal(git("status", "--porcelain").toString(), "");
  const grip = page.locator(".grip").first();
  await grip.focus();
  const width = Number(await grip.getAttribute("aria-valuenow"));
  await page.keyboard.press("ArrowRight");
  assert.equal(await grip.getAttribute("aria-valuenow"), String(width + 12));
  await page.keyboard.press("Shift+ArrowLeft");
  assert.equal(await grip.getAttribute("aria-valuenow"), String(width + 11));
  async function switchLanguage(lang: "ja" | "en", state: RegExp) {
    await el("settings").click();
    await page
      .getByLabel("言語 / Language", { exact: true })
      .selectOption(lang);
    await waitText(el("state"), state);
    assert.equal(await page.locator("html").getAttribute("lang"), lang);
  }
  await page.keyboard.press("Shift+ArrowRight");
  assert.equal(await el("search").count(), 0);
  await page.evaluate(() =>
    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: "diagnostic",
      }),
    ),
  );
  await page.locator(".toast").waitFor();
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await el("search").waitFor();
  assert(
    await el("search").evaluate((input) => document.activeElement === input),
  );
  await page.keyboard.press("Escape");
  service.store.db.exec(failRegistration);
  await assert.rejects(service.api.create(repo, "登録待ち"));
  service.store.db.exec("DROP TRIGGER fail_registration");
  const [pending] = service.api.pendingSessions();
  assert.ok(pending);
  await switchLanguage("en", /^Completed$/);
  await page.getByRole("button", { name: "Recovery (1)" }).waitFor();
  await inspectToolbar(page, "en");
  await service.api.forgetPendingSession(pending.id);
  await inspectCoverage(page, "en");
  await inspectJUnitReport(page, "en", reserved.cwd);
  await page.setViewportSize({ width: 1020, height: 660 });
  await page.getByRole("button", { name: /^Changes [0-9]+$/ }).click();
  await page.getByRole("button", { name: "Since last review" }).click();
  await waitText(line, /local\s+edit/);
  await page
    .getByRole("button", { name: "Mark this version as reviewed" })
    .waitFor();
  await page.getByRole("button", { name: "All changes", exact: true }).click();
  await page.setViewportSize({ width: 1536, height: 960 });
  assert.equal(await grip.getAttribute("aria-valuenow"), String(width + 12));
  await grip.focus();
  await page.keyboard.press("Control+Shift+p");
  await el("search").fill("Build");
  await waitText(page.locator(".results .selected"), /Build & test/);
  assert.equal(await page.locator(".results button").count(), 1);
  await el("search").fill("");
  await page.locator("#result-1").waitFor();
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await el("search").getAttribute("aria-activedescendant"),
    "result-1",
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift");
  await page.keyboard.press("Shift");
  await el("search").fill("hello");
  await page
    .locator(".results")
    .getByText("hello.ts", { exact: true })
    .first()
    .waitFor();
  await page.keyboard.press("Escape");
  await switchLanguage("ja", /^完了$/);
  await page.locator("dialog").waitFor({ state: "hidden" });
  const { features, parallel } = await import("./features.ts");
  await features(page, service, id);
  await parallel(page, service, repo);
  const { chooseProject } = await import("./search-journey.ts");
  await chooseProject(page, service, repo);
  const { reviewLargeChange } = await import("./large-review-journey.ts");
  await reviewLargeChange(page, service, repo);
  const gitOnly = join(scratch, "git-only");
  mkdirSync(gitOnly);
  symlinkSync(
    execFileSync("/bin/sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim(),
    join(gitOnly, "git"),
  );
  const fixturePath = process.env.PATH;
  for (const [name, guidance] of [
    ["CLI 未導入", "codex --version"],
    ["認証拒否", "codex login status"],
  ] as const) {
    const session = await service.api.create(repo, name);
    await page.reload();
    await page.locator(".sessions button").filter({ hasText: name }).click();
    const prompt = "挨拶を書いてください";
    try {
      if (name === "CLI 未導入") process.env.PATH = gitOnly;
      else process.env.GROVE_FIXTURE_REJECT_AUTH = "1";
      await el("prompt").fill(prompt);
      await el("send").click();
      await waitText(el("state"), /^失敗$/);
      await waitText(page.locator(".stream"), guidance);
    } finally {
      process.env.PATH = fixturePath;
      delete process.env.GROVE_FIXTURE_REJECT_AUTH;
    }
    service.store.db.close();
    service = new Service(db, notify);
    await page.reload();
    const previous = await page.locator(".stream article.user pre").innerText();
    assert.equal(previous, prompt);
    await el("prompt").fill(previous);
    await el("send").click();
    await waitText(el("state"), /^完了$/);
    assert.deepEqual(
      service.api
        .detail(session.id)
        .events.filter((event) => event.kind === "user")
        .map((event) => event.text),
      [prompt, prompt],
    );
    assert.match(
      readFileSync(join(session.cwd, "hello.ts"), "utf8"),
      /export const greeting/,
    );
  }
  await page.keyboard.press("Control+Alt+n");
  const provider = page.getByRole("combobox", { name: "エージェント" });
  assert.equal(await provider.inputValue(), "codex");
  await provider.selectOption("claude");
  await el("repo").fill(repo);
  if (process.env.GROVE_PROVIDER_SCREENSHOT)
    await page.screenshot({ path: process.env.GROVE_PROVIDER_SCREENSHOT });
  await el("create").click();
  const prompt = page.getByRole("textbox", { name: "Claude Code への依頼" });
  await prompt.fill("ファイルを作って");
  await el("send").click();
  await page.getByRole("button", { name: "許可", exact: true }).click();
  await waitText(el("state"), /^完了$/);
  await page.reload();
  await prompt.waitFor();
  assert.equal(service.api.list()[0].provider, "claude");
  const { revisitBookmarks } = await import("./bookmarks-journey.ts");
  await revisitBookmarks(page, service, repo, (fail) => {
    bookmarkInspectionFailure = fail;
  });
  assert.deepEqual(errors, []);
  logger.info(
    "OK: セッションの作成・実行、Monacoの範囲選択、レビュー、版の比較、永続化、Shiftの2回押しとファジー検索、編集・保存、キー操作によるペインのサイズ変更、日英の設定切り替え、パレットでの移動",
  );
} catch (error) {
  const page = currentPage;
  if (page && !page.isClosed()) {
    logger.error(
      (await page.locator("body").innerText()).slice(0, ERROR_PREVIEW_CHARS),
    );
    if (process.env.GROVE_SCREENSHOT)
      await page.screenshot({ path: process.env.GROVE_SCREENSHOT });
  }
  throw error;
} finally {
  await browser?.close();
  if (service) for (const task of service.tasks.values()) task.agent.close();
  if (service?.store.db.isOpen) service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
