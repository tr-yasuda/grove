import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, type Page } from "playwright";
import { Service } from "../src/service.ts";
import { browserSelection, launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const screenshotDir = process.env.GROVE_REVIEW_PRACTICE_SCREENSHOTS;
const entry = new URL("../dist/index.html", import.meta.url).href;
async function screenshot(page: Page, name: string) {
  if (screenshotDir)
    await page.screenshot({ path: join(screenshotDir, `${name}.png`) });
}

const ja = {
  palette: "コマンドパレット",
  practice: "差分レビューの練習",
  newSession: "新規セッション",
};
const en = {
  palette: "Command palette",
  practice: "Practice reviewing changes",
  newSession: "New session",
};

async function openPractice(page: Page, locale = ja) {
  await page.keyboard.press("Control+Shift+p");
  return choosePractice(page, locale);
}

async function choosePractice(page: Page, locale: typeof ja) {
  const palette = page.getByRole("dialog", {
    name: locale.palette,
    exact: true,
  });
  const query = palette.getByRole("combobox", { name: locale.palette });
  await query.fill(locale.practice);
  await palette.getByRole("option", { name: locale.practice }).waitFor();
  await query.press("Enter");
  const practice = page.getByRole("dialog", { name: locale.practice });
  await practice.waitFor();
  return practice;
}

async function connectEmptyWorkspace(page: Page, locale = ja) {
  page.setDefaultTimeout(5_000);
  const invoked: string[] = [];
  await page.exposeFunction("invoke", (method: string) => {
    invoked.push(method);
    if (method === "list" || method === "pendingSessions") return [];
    if (method === "flushDraftStorage") return;
    throw Error(method);
  });
  await page.addInitScript((english) => {
    if (english) localStorage.setItem("grove.locale", "en");
    window.grove = {
      invoke: window.invoke,
      on: () => () => {},
    };
  }, locale === en);
  await page.goto(entry);
  await page.getByRole("dialog", { name: locale.newSession }).waitFor();
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.grove.flushDraftStorage = async () => {
      await window.invoke("flushDraftStorage");
    };
  });
  return invoked;
}

test("セッションなしで差分の変更後に練習コメントを追加し、再起動後も完了を確認できる", async () => {
  const profile = await mkdtemp(
    join(tmpdir(), "grove-review-practice-profile-"),
  );
  const launchProfile = () =>
    chromium.launchPersistentContext(profile, {
      ...browserSelection(process.env.CHROMIUM, process.env.CHROMIUM_CHANNEL),
      args: ["--allow-file-access-from-files", "--disable-gpu"],
      viewport: { width: 1280, height: 800 },
    });
  let browser = await launchProfile();
  try {
    let page = browser.pages()[0] ?? (await browser.newPage());
    const invoked = await connectEmptyWorkspace(page);
    const practice = await openPractice(page);
    const lines = practice.locator(".modified .view-line");
    await lines.filter({ hasText: "export function shouldRetry" }).click();
    await page.keyboard.press("Alt+c");
    await practice
      .getByRole("alert")
      .filter({ hasText: "変更後の 2 行目を 1 行だけ選んでください。" })
      .waitFor();
    assert.equal(
      await practice.getByRole("textbox", { name: /変更後 · L/ }).count(),
      0,
    );
    await screenshot(page, "review-practice-ja-wrong-line");

    const deletedLine = practice.locator(".line-delete .view-line").filter({
      hasText: "const maxAttempts = 3;",
    });
    await deletedLine.click();
    const guidance = practice.getByRole("alert").filter({
      hasText: "変更後の 2 行目を 1 行だけ選んでください。",
    });
    await guidance.waitFor();
    await practice.getByRole("button", { name: /^コメント/ }).click();
    await guidance.waitFor();
    assert.equal(
      await practice.getByRole("textbox", { name: /変更後 · L/ }).count(),
      0,
    );

    await practice.getByRole("button", { name: "次の変更箇所" }).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Alt+c");
    const note = practice.getByRole("textbox", { name: /変更後 · L2/ });
    assert.equal(
      await note.evaluate((field) => field === document.activeElement),
      true,
    );
    await note.fill("　 ");
    await note.press("Control+Enter");
    await practice
      .getByRole("alert")
      .filter({ hasText: "コメントを入力してください。" })
      .waitFor();

    const practiceComment = "一時的な失敗に備えて再試行を残したいです。";
    await note.fill(practiceComment);
    await screenshot(page, "review-practice-ja-comment");
    await note.dispatchEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      isComposing: true,
    });
    await note.dispatchEvent("keydown", { key: "Escape", keyCode: 229 });
    assert.equal(await note.inputValue(), practiceComment);
    await note.press("Control+Enter");
    await practice.getByText("練習完了", { exact: true }).waitFor();
    await screenshot(page, "review-practice-ja-complete");
    await browser.close();
    browser = await launchProfile();
    page = browser.pages()[0] ?? (await browser.newPage());
    const restartedInvocations = await connectEmptyWorkspace(page);
    const reopened = await openPractice(page);
    await reopened.getByText("練習完了", { exact: true }).waitFor();
    const retry = reopened.getByRole("button", { name: "もう一度練習" });
    assert.equal(
      await retry.evaluate((button) => button === document.activeElement),
      true,
    );
    await retry.press("Enter");
    await reopened
      .locator(".modified .view-line")
      .filter({ hasText: "const maxAttempts = 1;" })
      .waitFor();
    assert.equal(
      await reopened.getByText("練習完了", { exact: true }).count(),
      0,
    );
    assert.deepEqual([...new Set(invoked)].sort(), ["list", "pendingSessions"]);
    assert.deepEqual([...new Set(restartedInvocations)].sort(), [
      "list",
      "pendingSessions",
    ]);
  } finally {
    await browser.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("練習中に容量不足でも、実レビューの記録と最近開いたファイルを保ち、完了の保存をやり直せる", async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 680 },
    });
    const invoked = await connectEmptyWorkspace(page, en);
    const drafts = {
      "grove.note.real-review":
        '{"anchor":{"side":"new","start":1,"end":1,"code":"preserved"},"text":"Actual review draft"}',
      "grove.lastReview.active-session":
        '"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
      "grove.recentFiles": '{"active-session":[{"path":"invoice.js"}]}',
    };
    await page.evaluate((records) => {
      for (const [key, value] of Object.entries(records))
        localStorage.setItem(key, value);
      const getItem = Storage.prototype.getItem;
      const setItem = Storage.prototype.setItem;
      const removeItem = Storage.prototype.removeItem;
      let quotaExceeded = true;
      window.addEventListener("practice-release-quota", () => {
        quotaExceeded = false;
      });
      function markReviewAccess(key: string) {
        if (key.startsWith("grove.note."))
          document.documentElement.dataset.practiceTouchedReviewDraft = "yes";
      }
      Storage.prototype.getItem = function (key) {
        markReviewAccess(key);
        if (key === "grove.practice.review.v1" && quotaExceeded)
          throw new DOMException("denied", "SecurityError");
        return getItem.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        markReviewAccess(key);
        if (quotaExceeded) throw new DOMException("full", "QuotaExceededError");
        return setItem.call(this, key, value);
      };
      Storage.prototype.removeItem = function (key) {
        markReviewAccess(key);
        return removeItem.call(this, key);
      };
    }, drafts);

    const practice = await openPractice(page, en);
    await practice
      .getByRole("alert")
      .filter({
        hasText: "Couldn't read previous completion.",
      })
      .waitFor();
    const line = practice.locator(".modified .view-line").filter({
      hasText: "const maxAttempts = 1;",
    });
    await line.click();
    await practice.getByRole("button", { name: /^Comment/ }).click();
    const note = practice.getByRole("textbox", { name: /After · L2/ });
    await note.fill("Keep the previous retry limit.");
    await note.press("Escape");
    await note.waitFor({ state: "hidden" });
    await page.keyboard.press("Alt+c");
    assert.equal(await note.inputValue(), "");
    await note.fill("Restore the previous limit.");
    assert.equal(
      await practice
        .locator("section")
        .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
      true,
    );
    const box = await note.boundingBox();
    assert(box);
    const right = box.x + box.width - 4;
    await page.mouse.move(right, box.y + box.height - 4);
    await page.mouse.down();
    await page.mouse.move(right, box.y + box.height + 175, { steps: 5 });
    await page.mouse.up();
    await screenshot(page, "review-practice-en-narrow");
    await practice.getByRole("button", { name: "Add comment" }).click();

    await practice.getByText("Practice complete", { exact: true }).waitFor();
    const failure = practice.getByRole("alert").filter({
      hasText: "Couldn't save completion.",
    });
    await failure.waitFor();
    await screenshot(page, "review-practice-en-save-failure");
    assert.equal(
      await page
        .locator("html")
        .getAttribute("data-practice-touched-review-draft"),
      null,
    );
    assert.deepEqual(
      await page.evaluate(
        (keys) =>
          Object.fromEntries(
            keys.map((key) => [key, localStorage.getItem(key)]),
          ),
        Object.keys(drafts),
      ),
      drafts,
    );
    assert.deepEqual([...new Set(invoked)].sort(), ["list", "pendingSessions"]);
    await page.evaluate(() =>
      window.dispatchEvent(new Event("practice-release-quota")),
    );
    assert.equal(
      await practice
        .getByRole("button", { name: "Retry saving completion" })
        .evaluate((button) => document.activeElement === button),
      true,
    );
    await page.keyboard.press("Enter");
    await failure.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await practice.waitFor({ state: "hidden" });
    await (
      await openPractice(page, en)
    )
      .getByText("Practice complete", { exact: true })
      .waitFor();
  } finally {
    await browser.close();
  }
});

test("実際のレビュー下書きと未保存のファイル編集を保ち、操作元のフォーカスに戻る", async () => {
  const profile = await mkdtemp(join(tmpdir(), "grove-review-practice-"));
  const repo = join(profile, "repo");
  process.env.ADE_WORKTREES = join(profile, "trees");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  const browser = await launchChromium();
  try {
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    await writeFile(join(repo, "billing.txt"), "Original invoice\n");
    git("add", "billing.txt");
    git(...testGitIdentity, "commit", "-qm", "Add invoice");
    const session = await service.api.create(repo, "請求書");
    const worktreeFile = join(session.cwd, "billing.txt");
    const diskText = "Current invoice\n";
    await writeFile(worktreeFile, diskText);

    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    page.setDefaultTimeout(6_000);
    const requests: string[] = [];
    const external: string[] = [];
    page.on("request", (request) => {
      if (/^https?:/.test(request.url()))
        external.push(new URL(request.url()).host);
    });
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        requests.push(method);
        if (method === "flushDraftStorage" || method === "vitePreviewStatus")
          return;
        const operation: unknown = Object.hasOwn(service.api, method)
          ? Reflect.get(service.api, method)
          : undefined;
        assert.equal(typeof operation, "function", method);
        return Reflect.apply(
          operation as (...args: unknown[]) => unknown,
          service.api,
          args,
        );
      },
    );
    await page.addInitScript((id) => {
      localStorage.setItem("current", JSON.stringify(id));
      window.grove = {
        invoke: window.invoke,
        on: () => () => {},
        flushDraftStorage: async () => {
          await window.invoke("flushDraftStorage");
        },
      };
    }, session.id);
    await page.goto(entry);

    await page
      .locator(".modified .view-line")
      .filter({ hasText: "Current invoice" })
      .click();
    await page.keyboard.press("Alt+c");
    const draft = page.locator("#gc-comment");
    const draftText = "実際のレビューに残しておく下書き";
    await draft.fill(draftText);
    const originalNotes = await page.evaluate(() =>
      Object.entries(localStorage).filter(([key]) =>
        key.startsWith("grove.note."),
      ),
    );
    assert.equal(originalNotes.length, 1);
    assert.match(originalNotes[0][1], /実際のレビューに残しておく下書き/);
    const paletteButton = page.getByRole("button", {
      name: ja.palette,
      exact: true,
    });
    await paletteButton.click();
    const requestsBeforePractice = requests.length;
    const practice = await choosePractice(page, ja);
    await practice
      .locator(".modified .view-line")
      .filter({ hasText: "const maxAttempts = 1;" })
      .click();
    await page.keyboard.press("Alt+c");
    const practiceNote = practice.getByRole("textbox", { name: /変更後 · L2/ });
    await practiceNote.fill("練習のコメント");
    assert.equal(await draft.inputValue(), draftText);
    assert.notEqual(
      await practiceNote.getAttribute("id"),
      await draft.getAttribute("id"),
    );
    await practiceNote.press("Control+Enter");
    await practice.getByText("練習完了", { exact: true }).waitFor();
    await practice.getByRole("button", { name: "練習を閉じる" }).click();
    assert.equal(
      await paletteButton.evaluate(
        (button) => button === document.activeElement,
      ),
      true,
    );
    assert.equal(await draft.inputValue(), draftText);
    assert.deepEqual(
      await page.evaluate(() =>
        Object.entries(localStorage).filter(([key]) =>
          key.startsWith("grove.note."),
        ),
      ),
      originalNotes,
    );
    assert.deepEqual(requests.slice(requestsBeforePractice), []);

    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    const search = page.getByRole("combobox", { name: "すべてを検索" });
    await search.fill("billing.txt");
    await page
      .getByRole("option", { name: /ファイル.*billing\.txt/ })
      .waitFor();
    await search.press("Enter");
    const editorLine = page
      .locator(".gc-file-host .view-line")
      .filter({ hasText: "Current invoice" });
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await editorLine.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" - unsaved");
    await editorLine.filter({ hasText: "Current invoice - unsaved" }).waitFor();
    await page.evaluate(() => {
      window.dispatchEvent(
        new PromiseRejectionEvent("unhandledrejection", {
          promise: Promise.resolve(),
          reason: new Error("編集中の作業のエラー"),
        }),
      );
    });
    const workspaceError = page.getByRole("button", {
      name: /編集中の作業のエラー/,
    });
    await workspaceError.waitFor();
    await openPractice(page);
    await page.keyboard.press("Escape");
    await practice.waitFor({ state: "hidden" });
    await workspaceError.waitFor();
    await page.locator(".gc-file-host :focus").waitFor({ state: "attached" });
    await page.keyboard.type(" - continued");
    await editorLine
      .filter({ hasText: "Current invoice - unsaved - continued" })
      .waitFor();
    assert.equal(await readFile(worktreeFile, "utf8"), diskText);
    assert.deepEqual(external, []);
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(profile, { recursive: true, force: true });
  }
});
