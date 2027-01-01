import { closeTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { _electron as electron, type Locator, type Page } from "playwright";
import { logger } from "../src/platform/logger.ts";

const TIMEOUT_MS = 15_000;
const SESSION_NAME = "取引先の割引率";
const CHANGE = "discount.mjs";
const PROMPT = "請求の割引率を20%に変更してください。";
const COMMENT = "取引先と確認しました。割引率を15%に修正してください。";
const COMMIT = "fix: set requested discount";

const root = resolve(import.meta.dirname, "..");
const sourceLine = (rate: number) => `export const discountPercent = ${rate};`;
const sourceFile = (rate: number) => sourceLine(rate) + "\n";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function waitText(locator: Locator, hasText: string | RegExp) {
  await locator.filter({ hasText }).waitFor({ state: "visible" });
}

export async function checkDailyJourney(electronArgs: string[]) {
  const electronPath: unknown = createRequire(import.meta.url)("electron");
  assert(typeof electronPath === "string");
  const executablePath = electronPath;
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "grove-daily-")));
  const repo = join(scratch, "billing");
  const worktrees = join(scratch, "worktrees");
  const receipts = join(scratch, "receipts.jsonl");
  const profile = join(scratch, "profile");
  const bin = join(scratch, "bin");
  const index = join(repo, ".git", "index");
  const discountTestName = "割引率が契約どおり";
  const screenshotDir = process.env.GROVE_DAILY_SCREENSHOTS;
  async function capture(page: Page, filename: string) {
    if (screenshotDir) {
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({ path: join(screenshotDir, filename) });
    }
  }

  function peerReceipts() {
    return readFileSync(receipts, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }

  function assertReviewDelivery(
    checkout: string,
    originalHead: string,
    reviewedTree: string,
  ) {
    const received = peerReceipts();
    assert.deepEqual(
      received.map((entry) => [entry.method, entry.cwd]),
      [
        ["thread/start", checkout],
        ["turn/start", checkout],
        ["approval/reply", checkout],
        ["change/written", checkout],
        ["thread/resume", checkout],
        ["turn/start", checkout],
        ["change/written", checkout],
      ],
    );
    const [
      ,
      initialTurn,
      approvalReply,
      initialWrite,
      resumedThread,
      reviewTurn,
      reviewWrite,
    ] = received;
    assert.deepEqual(approvalReply.params, {
      id: "discount-edit-approval",
      result: { decision: "accept" },
    });
    assert.deepEqual(initialWrite.params, { path: CHANGE, rate: 20 });
    assert.equal(resumedThread.params.threadId, "discount-review");
    assert.deepEqual(reviewWrite.params, { path: CHANGE, rate: 15 });
    for (const entry of [initialTurn, reviewTurn]) {
      assert.equal(entry.params.threadId, "discount-review");
      assert.equal(entry.params.input.length, 1);
      assert.equal(entry.params.input[0].type, "text");
    }
    assert.equal(initialTurn.params.input[0].text, PROMPT);
    const reviewPrompt = String(reviewTurn.params.input[0].text);
    const reviewPayload = JSON.parse(
      reviewPrompt.slice(reviewPrompt.lastIndexOf("\n") + 1),
    );
    assert.match(reviewedTree, /^[a-f\d]{40,64}$/u);
    assert.deepEqual(reviewPayload, [
      {
        path: CHANGE,
        oldPath: CHANGE,
        base: originalHead,
        target: reviewedTree,
        side: "new",
        start: 1,
        end: 1,
        code: sourceLine(20),
        text: COMMENT,
      },
    ]);
  }

  const selectedSession = (page: Page) =>
    page
      .getByRole("region", { name: "セッション一覧" })
      .getByRole("button", { name: new RegExp(SESSION_NAME) });
  const changeRow = (page: Page) =>
    page.getByTestId("change").and(page.getByTitle(CHANGE, { exact: true }));
  const diffLine = (page: Page, rate: number, pane = "modified") =>
    page
      .locator(`.${pane} .view-line`)
      .filter({ hasText: new RegExp(`discountPercent\\s*=\\s*${rate};`) });
  const commentCard = (page: Page) =>
    page.getByTestId("note").filter({ hasText: COMMENT });
  const sendReview = (page: Page) =>
    page.getByRole("button", { name: /^修正を依頼 · 1$/u });

  async function withApp<T>(operation: (page: Page) => Promise<T>) {
    const app = await electron.launch({
      executablePath,
      args: [root, `--user-data-dir=${profile}`, ...electronArgs],
      chromiumSandbox: true,
      cwd: root,
      timeout: TIMEOUT_MS,
      env: {
        ...process.env,
        PATH: bin + delimiter + process.env.PATH,
        SHELL: "/bin/sh",
        ADE_WORKTREES: worktrees,
        GROVE_DAILY_RECEIPTS: receipts,
        GROVE_DAILY_FIXTURE: join(root, "test", "fixtures", "daily-codex.ts"),
      },
    });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(TIMEOUT_MS);
      try {
        return await operation(page);
      } catch (error) {
        // 承認待ちで試験が失敗すると、終了確認のネイティブダイアログが自動試験を止める。
        await app.evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        });
        await capture(page, "daily-error.png");
        throw error;
      }
    } finally {
      await closeTestApp(app);
    }
  }

  try {
    mkdirSync(repo);
    mkdirSync(bin);
    writeFileSync(
      join(bin, "codex"),
      '#!/bin/sh\nexec node "$GROVE_DAILY_FIXTURE" "$@"\n',
      { mode: 0o700 },
    );
    git(repo, "init", "-q");
    git(repo, "config", "user.name", "Daily Test");
    git(repo, "config", "user.email", "daily-test@example.org");
    git(repo, "config", "commit.gpgSign", "false");
    writeFileSync(join(repo, CHANGE), sourceFile(10));
    writeFileSync(
      join(repo, "discount.test.mjs"),
      `import assert from "node:assert/strict";
import { test } from "node:test";
import { discountPercent } from "./discount.mjs";
test(${JSON.stringify(discountTestName)}, () => assert.equal(discountPercent, 15));
`,
    );
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    const originalHead = git(repo, "rev-parse", "HEAD");
    const originalBranch = git(repo, "branch", "--show-current");
    writeFileSync(join(repo, CHANGE), sourceFile(5));
    git(repo, "add", CHANGE);
    writeFileSync(join(repo, CHANGE), sourceFile(7));
    writeFileSync(join(repo, "draft.txt"), "元の作業の下書き\n");
    const originalIndex = readFileSync(index);
    const originalStatus = git(
      repo,
      "--no-optional-locks",
      "status",
      "--porcelain",
    );
    assert.equal(originalStatus, `MM ${CHANGE}\n?? draft.txt`);

    const { checkout, checkoutBranch } = await withApp(async (page) => {
      const create = page.getByRole("button", { name: "セッションを作成" });
      await create.waitFor();
      await capture(page, "daily-create.png");
      await page.getByLabel("Git リポジトリ", { exact: true }).fill(repo);
      await page.getByLabel("セッション名", { exact: true }).fill(SESSION_NAME);
      await create.click();
      const prompt = page.getByRole("textbox", { name: "Codex への依頼" });
      await prompt.waitFor();
      const checkout =
        (await selectedSession(page).getAttribute("title")) ?? "";
      assert.equal(dirname(checkout), worktrees);
      assert.equal(git(checkout, "rev-parse", "--show-toplevel"), checkout);
      assert.equal(git(checkout, "rev-parse", "HEAD"), originalHead);
      assert.equal(
        readFileSync(join(checkout, CHANGE), "utf8"),
        sourceFile(10),
      );
      assert(!existsSync(join(checkout, "draft.txt")));
      const checkoutBranch = git(checkout, "branch", "--show-current");
      assert(checkoutBranch);
      assert.notEqual(checkoutBranch, originalBranch);

      await prompt.fill(PROMPT);
      await prompt.press("Control+Enter");
      const approval = page.locator(".ask");
      const allow = approval.getByRole("button", { name: "許可", exact: true });
      await allow.waitFor();
      const patch = approval.getByRole("region", { name: CHANGE });
      await waitText(approval, "割引率を更新します。");
      assert.deepEqual(await patch.locator("pre").allTextContents(), [
        JSON.stringify({ kind: { type: "update", move_path: null } }),
        `@@ -1 +1 @@\n-${sourceLine(10)}\n+${sourceLine(20)}`,
      ]);
      assert.equal(
        readFileSync(join(checkout, CHANGE), "utf8"),
        sourceFile(10),
      );
      assert.equal(git(checkout, "status", "--porcelain"), "");
      assert.deepEqual(
        peerReceipts().map((entry) => entry.method),
        ["thread/start", "turn/start"],
      );
      await allow.scrollIntoViewIfNeeded();
      await capture(page, "daily-approval.png");
      await allow.click();
      await waitText(page.getByTestId("state"), /^完了$/u);
      assert.equal(
        readFileSync(join(checkout, CHANGE), "utf8"),
        sourceFile(20),
      );
      await approval.waitFor({ state: "detached" });
      await waitText(page.locator(".stream"), "割引率を20%に変更しました。");
      await page.getByRole("button", { name: /^変更 1$/u }).click();
      await changeRow(page).click();
      const line = diffLine(page, 20);
      await line.click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
      await page.keyboard.press("Alt+c");
      const field = page.getByRole("textbox", { name: /変更後 · L1/u });
      assert.match(
        await page.locator('label[for="gc-comment"]').innerText(),
        /変更後 · L1\s+export const discountPercent = 20;/u,
      );
      await field.fill(COMMENT);
      await capture(page, "daily-comment.png");
      await field.press("Control+Enter");
      await field.waitFor({ state: "detached" });
      await waitText(commentCard(page), "下書き");
      await sendReview(page).waitFor();
      assert.deepEqual(
        peerReceipts().map((entry) => entry.method),
        ["thread/start", "turn/start", "approval/reply", "change/written"],
      );
      return { checkout, checkoutBranch };
    });

    const reviewedTree = await withApp(async (page) => {
      await selectedSession(page).click();
      await waitText(page.getByTestId("state"), /^完了$/u);
      await waitText(page.locator(".stream"), "割引率を20%に変更しました。");
      await waitText(commentCard(page), "下書き");
      await commentCard(page)
        .getByRole("button", { name: /discount\.mjs · 変更後 1 行目/u })
        .click();
      await diffLine(page, 20).waitFor();
      assert.equal(peerReceipts().length, 4);
      await capture(page, "daily-restored.png");

      await sendReview(page).click();
      await waitText(page.getByTestId("state"), /^完了$/u);
      await waitText(page.locator(".stream"), "割引率を15%に修正しました。");
      assert.equal(
        readFileSync(join(checkout, CHANGE), "utf8"),
        sourceFile(15),
      );
      const from = page.getByLabel("比較元", { exact: true });
      const to = page.getByLabel("比較先", { exact: true });
      const beforeReview = from
        .locator("option")
        .filter({ hasText: /^[0-9a-f]{7} · 実行前/u })
        .first();
      await beforeReview.waitFor({ state: "attached" });
      const beforeReviewTree = await beforeReview.getAttribute("value");
      assert(beforeReviewTree);
      assert.equal(
        (await beforeReview.innerText()).split(" · ")[0],
        beforeReviewTree.slice(0, 7),
      );
      await from.selectOption(beforeReviewTree);
      await to.selectOption("");
      await changeRow(page).click();
      await diffLine(page, 20, "original").waitFor();
      await diffLine(page, 15).waitFor();
      await page.getByRole("button", { name: /^レビュー 1/u }).click();
      await waitText(commentCard(page), "送信済み");
      await capture(page, "daily-result.png");

      await page
        .getByTitle("ターミナルの表示切り替え", { exact: true })
        .click();
      const terminal = page.getByRole("textbox", { name: "ターミナル入力" });
      await terminal.focus();
      await page.keyboard.type("node --test discount.test.mjs");
      await page.keyboard.press("Enter");
      await waitText(page.locator(".xterm-rows"), discountTestName);
      await waitText(page.locator(".xterm-rows"), /pass 1/u);
      await page.keyboard.type(
        `git add ${CHANGE} && git commit -m "${COMMIT}"`,
      );
      await page.keyboard.press("Enter");
      await waitText(
        page.locator(".xterm-rows"),
        /1 file changed, 1 insertion\(\+\), 1 deletion\(-\)/u,
      );
      await capture(page, "daily-commit.png");
      return beforeReviewTree;
    });

    assertReviewDelivery(checkout, originalHead, reviewedTree);
    assert.equal(git(checkout, "cat-file", "-t", reviewedTree), "tree");
    assert.equal(
      git(checkout, "show", `${reviewedTree}:${CHANGE}`),
      sourceLine(20),
    );
    assert.equal(
      git(checkout, "diff", "--name-only", originalHead, reviewedTree),
      CHANGE,
    );
    assert.equal(git(checkout, "log", "-1", "--format=%s"), COMMIT);
    assert.equal(git(checkout, "branch", "--show-current"), checkoutBranch);
    assert.equal(git(checkout, "rev-parse", "HEAD^"), originalHead);
    assert.equal(git(checkout, "diff", "--name-only", "HEAD^", "HEAD"), CHANGE);
    assert.equal(git(checkout, "show", `HEAD:${CHANGE}`), sourceLine(15));
    assert.equal(git(checkout, "status", "--porcelain"), "");
    assert.equal(git(repo, "rev-parse", "HEAD"), originalHead);
    assert.equal(git(repo, "branch", "--show-current"), originalBranch);
    assert.equal(
      git(repo, "--no-optional-locks", "status", "--porcelain"),
      originalStatus,
    );
    assert.deepEqual(readFileSync(index), originalIndex);
    assert.equal(readFileSync(join(repo, CHANGE), "utf8"), sourceFile(7));
    assert.equal(
      readFileSync(join(repo, "draft.txt"), "utf8"),
      "元の作業の下書き\n",
    );
    logger.info(
      "PASS 新規セッションから承認、再起動、行レビュー、PTYでのテストとコミットまで完了し、元の作業を保持する",
    );
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}

if (import.meta.main) await checkDailyJourney(process.argv.slice(2));
