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
import { delimiter, join } from "node:path";
import type { Browser, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import {
  installGitHubCli,
  outdatedComment,
  pullTitle,
  pullUrl,
  repository,
  reviewComment,
} from "./fixtures/githubCli.ts";

declare global {
  interface Window {
    githubBrowserInvoke: Window["grove"]["invoke"];
    githubBrowserSignal: (id: string) => void;
  }
}

const scratch = mkdtempSync(join(tmpdir(), "grove-github-browser-"));
const repo = join(scratch, "settings-project");
const database = join(scratch, "sessions.sqlite");
const screenshots = process.env.GROVE_GITHUB_SCREENSHOTS;
const ACTION_TIMEOUT_MS = 15_000;
const DIAGNOSTIC_CHARS = 1600;
const primary = "設定のレビュー";
const secondary = "別の設定作業";
const initialDraft = "既存の依頼内容を維持してください。";
const otherDraft = "別セッションの下書きです。";
const previousLine = 'export const locale = "ja";';
const newLine = 'export const locale = "en";';
let browser: Browser | undefined;
let page: Page | undefined;
let service: Service | undefined;

try {
  mkdirSync(repo);
  delete process.env.GH_TOKEN;
  delete process.env.GITHUB_TOKEN;
  process.env.GH_CONFIG_DIR = join(scratch, "gh-config");
  process.env.ADE_WORKTREES = join(scratch, "worktrees");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: join(scratch, "gitconfig"),
      },
    });
  git("init", "-q", "-b", "main", "--template=");
  git("config", "core.hooksPath", "/dev/null");
  git("config", "commit.gpgSign", "false");
  git("config", "user.name", "Grove Test");
  git("config", "user.email", "grove@example.org");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  const settings = join(repo, "settings.ts");
  writeFileSync(settings, `${previousLine}\n`);
  git("add", "settings.ts");
  git("commit", "-qm", "Initial settings");
  const base = git("rev-parse", "HEAD").trim();
  git("switch", "-qc", "update-settings");
  writeFileSync(settings, `${newLine}\n`);
  git("commit", "-qam", "Refresh settings");
  const head = git("rev-parse", "HEAD").trim();
  const diff = git("diff", "--no-color", base, head);
  git("switch", "-q", "main");
  writeFileSync(settings, `// Staged work\n${previousLine}\n`);
  git("add", "settings.ts");
  writeFileSync(settings, `// Unstaged work\n${previousLine}\n`);
  const untracked = join(repo, "notes.txt");
  writeFileSync(untracked, "Untracked work\n");
  const sourceState = () => ({
    head: git("rev-parse", "HEAD"),
    index: git("ls-files", "--stage"),
    status: git("status", "--porcelain"),
    settings: readFileSync(settings, "utf8"),
    untracked: readFileSync(untracked, "utf8"),
  });
  const original = sourceState();
  const bin = installGitHubCli(scratch, { base, head, diff });
  process.env.PATH = [
    bin,
    join(import.meta.dirname, "fixtures"),
    process.env.PATH,
  ].join(delimiter);
  process.env.GROVE_FAKE = "1";

  browser = await launchChromium();
  const renderer = await browser.newPage({
    viewport: { width: 1020, height: 660 },
  });
  page = renderer;
  renderer.setDefaultTimeout(ACTION_TIMEOUT_MS);
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];
  renderer.on("pageerror", (error) => pageErrors.push(error.message));
  await renderer.route(/^https?:\/\//, async (route) => {
    externalRequests.push(new URL(route.request().url()).origin);
    await route.abort();
  });
  const backend = new Service(database, (id) => {
    void renderer
      .evaluate((changed) => window.githubBrowserSignal(changed), id)
      .catch(() => {});
  });
  service = backend;
  const handlers = {
    ...backend.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {
      throw Error("予期しない画面の再読み込み");
    },
    pluginCatalog: async () => {
      throw Error("予期しないカタログ取得");
    },
    setDialogLanguage: () => {},
    choose: async () => repo,
    terminal: async () => {},
    terminalDrained: () => {},
    input: () => {},
  };
  const forbiddenCalls: string[] = [];
  let allowWrites = false;
  let dropResponse = true;
  await renderer.exposeFunction(
    "githubBrowserInvoke",
    async (key: string, ...args: unknown[]) => {
      if (
        key === "run" ||
        key === "submitPrompt" ||
        (key === "githubExecute" && !allowWrites) ||
        key === "githubCreate"
      ) {
        forbiddenCalls.push(key);
        throw Error("閲覧と下書きの操作中に送信が発生しました");
      }
      const result = await dispatchDesktopRequest(handlers, key, args);
      if (key === "githubExecute" && dropResponse) {
        dropResponse = false;
        throw Error("応答を受信できませんでした");
      }
      return result;
    },
  );
  await renderer.addInitScript(() => {
    const listeners = new Set<(id: string) => void>();
    window.githubBrowserSignal = (id) => {
      for (const receive of listeners) receive(id);
    };
    window.grove = {
      invoke: window.githubBrowserInvoke,
      on(receive) {
        listeners.add(receive);
        return () => listeners.delete(receive);
      },
    };
  });
  await renderer.goto(new URL("../dist/index.html", import.meta.url).href);

  const sessionList = renderer.getByRole("region", {
    name: /^(セッション一覧|Session list)$/,
  });
  const sessionItem = (name: string) =>
    sessionList.getByRole("button", { name: new RegExp(`^${name}`) });
  const prompt = renderer.getByRole("textbox", {
    name: /^(Codex への依頼|Request for Codex)$/,
  });
  const restoredPrompt = prompt.and(
    renderer.locator('[data-draft-save-state="saved"]'),
  );
  for (const [name, draft] of [
    [secondary, otherDraft],
    [primary, initialDraft],
  ]) {
    if (name === primary)
      await renderer
        .getByRole("button", { name: "新規セッション", exact: true })
        .click();
    await renderer.getByRole("textbox", { name: "Git リポジトリ" }).fill(repo);
    await renderer.getByRole("textbox", { name: "セッション名" }).fill(name);
    await renderer
      .getByRole("button", { name: "セッションを作成", exact: true })
      .click();
    await sessionItem(name)
      .and(sessionList.locator('[aria-current="true"]'))
      .waitFor();
    await prompt.fill(draft);
  }

  const openGitHub = renderer.getByRole("button", {
    name: "GitHub",
    exact: true,
  });
  const panel = renderer.getByRole("region", { name: "GitHub", exact: true });
  const pullHeading = panel.getByRole("heading", {
    name: `#12 ${pullTitle}`,
    exact: true,
  });
  const listedPull = panel.getByRole("button", {
    name: new RegExp(`^#12 ${pullTitle}`),
  });
  const checkDiffHeadings = async (names: string[]) => {
    for (const name of names) {
      const heading = panel.getByRole("columnheader", { name, exact: true });
      const lines = await heading.evaluate((cell) => {
        const text = document.createRange();
        text.selectNodeContents(cell);
        return new Set(Array.from(text.getClientRects(), ({ top }) => top))
          .size;
      });
      assert.equal(lines, 1, name);
    }
  };
  const current = backend.api
    .list()
    .find((session) => session.name === primary)!;
  backend.store.log(current.id, "user", "複数行の履歴\n".repeat(6));
  for (let index = 1; index < 150; index++)
    backend.store.log(current.id, "user", `履歴 ${index}`);
  await renderer.evaluate((id) => window.githubBrowserSignal(id), current.id);
  const activity = renderer.getByRole("log");
  await activity.getByText("履歴 149", { exact: true }).waitFor();
  await activity.evaluate(() => new Promise(requestAnimationFrame));
  backend.store.log(current.id, "user", "最新の履歴を追従");
  await renderer.evaluate((id) => window.githubBrowserSignal(id), current.id);
  await activity.getByText("最新の履歴を追従", { exact: true }).waitFor();
  assert.ok(
    await activity.evaluate(
      (el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1,
    ),
  );
  await activity.evaluate(async (element) => {
    await new Promise(requestAnimationFrame);
    element.scrollTop = 420;
    await new Promise(requestAnimationFrame);
  });
  await openGitHub.press("Enter");
  await panel.getByRole("button", { name: "閉じる", exact: true }).click();
  assert.equal(await activity.evaluate((element) => element.scrollTop), 420);
  await openGitHub.press("Enter");
  await listedPull.waitFor();
  await renderer.keyboard.press("F6");
  await renderer.keyboard.press("Shift+F6");
  assert.ok(await panel.evaluate((el) => el.contains(document.activeElement)));
  await panel
    .getByRole("textbox", { name: "PR の番号または URL" })
    .fill(pullUrl);
  await panel.getByRole("button", { name: "開く", exact: true }).click();
  await pullHeading.waitFor();
  const diffTable = panel.getByRole("table");
  await checkDiffHeadings(["変更前", "変更後"]);
  const lineButtons = diffTable.getByRole("button");
  await lineButtons.first().focus();
  await renderer.keyboard.press("ArrowDown");
  assert.ok(
    await lineButtons.nth(1).evaluate((el) => el === document.activeElement),
  );
  await renderer.keyboard.press("Enter");
  assert.equal(await lineButtons.nth(1).getAttribute("aria-pressed"), "true");
  await panel.getByRole("button", { name: "行の選択を解除" }).click();
  await diffTable
    .getByRole("cell", { name: `-${previousLine}`, exact: true })
    .waitFor();
  await diffTable
    .getByRole("cell", { name: `+${newLine}`, exact: true })
    .waitFor();
  if (screenshots) {
    await diffTable.scrollIntoViewIfNeeded();
    await renderer.screenshot({
      path: join(screenshots, "github-diff-ja.png"),
    });
  }
  await panel.getByText(reviewComment, { exact: true }).waitFor();
  await panel.getByText(outdatedComment, { exact: true }).waitFor();
  const checks = panel.getByText("チェックと Actions", { exact: true });
  await checks.click();
  await panel
    .getByText("Account settings tests · failure", { exact: true })
    .waitFor();
  await checks.click();
  await panel
    .getByRole("button", { name: "セッションに PR を紐付ける", exact: true })
    .click();
  await sessionItem(primary)
    .filter({ hasText: /#12 · head CI failure · 未解決 2/ })
    .waitFor();
  const thread = panel.getByRole("checkbox", { name: /settings\.ts.*1/ });
  await thread.and(panel.locator(":enabled")).waitFor();
  assert.equal(await thread.count(), 1);
  const append = panel.getByRole("button", {
    name: "修正依頼の下書きに追加",
    exact: true,
  });
  assert.ok(await append.isDisabled());
  await thread.press("Space");
  assert.equal(await thread.isChecked(), true);
  if (screenshots)
    await renderer.screenshot({ path: join(screenshots, "github-12-ja.png") });

  await append.and(panel.locator(":enabled")).press("Enter");
  await prompt.waitFor();
  assert.equal(
    await prompt.evaluate((input) => input === document.activeElement),
    true,
  );
  const resultingDraft = await prompt.inputValue();
  assert.ok(resultingDraft.startsWith(`${initialDraft}\n\n`));
  for (const expected of [
    pullUrl,
    base,
    head,
    "settings.ts:1 (RIGHT)",
    newLine,
    reviewComment,
  ]) {
    assert.ok(resultingDraft.includes(expected), expected);
  }
  assert.ok(!resultingDraft.includes(outdatedComment));

  await sessionItem(secondary).click();
  await sessionItem(secondary)
    .and(sessionList.locator('[aria-current="true"]'))
    .waitFor();
  await restoredPrompt.waitFor();
  assert.equal(await prompt.inputValue(), otherDraft);
  assert.doesNotMatch(await sessionItem(secondary).innerText(), /#12\b/);
  await sessionItem(primary).click();
  await sessionItem(primary)
    .and(sessionList.locator('[aria-current="true"]'))
    .waitFor();
  await restoredPrompt.waitFor();
  assert.equal(await prompt.inputValue(), resultingDraft);

  await renderer.getByTestId("settings").click();
  await renderer
    .getByRole("combobox", { name: "言語 / Language" })
    .selectOption("en");
  await renderer.waitForFunction(() => document.documentElement.lang === "en");
  await restoredPrompt.waitFor();
  assert.equal(await prompt.inputValue(), resultingDraft);
  await openGitHub.click();
  await pullHeading.waitFor();
  await panel
    .getByRole("button", { name: "Back to list", exact: true })
    .click();
  await listedPull.click();
  await pullHeading.waitFor();
  await panel.getByRole("heading", { name: "Diff", exact: true }).waitFor();
  await checkDiffHeadings(["Before", "After"]);
  const status = sessionItem(primary).getByText(
    /head CI failure · Unresolved 2/,
  );
  assert.ok(
    await status.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
    "未解決件数まで表示する",
  );
  if (screenshots) {
    await diffTable.scrollIntoViewIfNeeded();
    await renderer.screenshot({
      path: join(screenshots, "github-diff-en.png"),
    });
  }
  await panel.getByText(reviewComment, { exact: true }).waitFor();
  await thread.scrollIntoViewIfNeeded();
  if (screenshots)
    await renderer.screenshot({ path: join(screenshots, "github-12-en.png") });
  await panel
    .getByRole("button", { name: "Close", exact: true })
    .press("Enter");
  await openGitHub.waitFor();
  assert.equal(
    await openGitHub.evaluate((button) => button === document.activeElement),
    true,
  );
  assert.equal(await prompt.inputValue(), resultingDraft);

  allowWrites = true;
  await openGitHub.click();
  await pullHeading.waitFor();
  const method = panel.getByRole("combobox", { name: "Merge method" });
  assert.equal(
    await method.isDisabled(),
    true,
    "別ブランチのマージを確認前に止める",
  );
  const reviewBody = panel.getByRole("textbox", { name: "Review body" });
  await reviewBody.fill("Browser review");
  await panel.getByRole("button", { name: "Review before submitting" }).click();
  const execute = renderer.getByRole("button", {
    name: "Execute",
    exact: true,
  });
  await execute.click();
  const applied = panel.getByRole("button", { name: "Applied", exact: true });
  await applied.waitFor();
  const posts = () =>
    readFileSync(join(scratch, "github-posts"), "utf8").trim().split("\n");
  assert.deepEqual(posts(), [`repos/${repository}/pulls/12/reviews`]);
  await renderer.reload();
  await openGitHub.click();
  await applied.waitFor();
  assert.equal(await reviewBody.inputValue(), "Browser review");
  await applied.click();
  await applied.waitFor({ state: "hidden" });
  assert.equal(await reviewBody.inputValue(), "");
  assert.equal(posts().length, 1);
  git("-C", current.cwd, "switch", "-q", "update-settings");
  await panel.getByRole("button", { name: "Refresh", exact: true }).click();
  await method.selectOption("squash");
  const confirmMerge = panel.getByRole("button", { name: "Confirm merge" });
  await confirmMerge.click();
  await execute.click();
  await panel.getByText(/対象の版、承認、CI 成功/).waitFor();
  assert.equal(posts().length, 1);
  writeFileSync(join(scratch, "checks-pass"), "ok");
  await method.selectOption("squash");
  await confirmMerge.click();
  await execute.click();
  await panel.getByText(/#12 をマージしました/).waitFor();
  assert.deepEqual(posts(), [
    `repos/${repository}/pulls/12/reviews`,
    `repos/${repository}/pulls/12/merge`,
  ]);
  assert.deepEqual(forbiddenCalls, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(sourceState(), original);
  await browser.close();
  browser = undefined;
  backend.store.db.close();
  service = new Service(database, () => {});
  const linked = service.api.list().find(({ name }) => name === primary);
  const separate = service.api.list().find(({ name }) => name === secondary);
  assert.ok(linked && separate);
  assert.deepEqual(linked.github, {
    repo: repository,
    number: 12,
    ci: "failure",
    unresolved: 2,
  });
  assert.equal(separate.github, undefined);
  assert.equal(linked.state, "ready");
  assert.equal(separate.state, "ready");
  logger.info(
    "OK: GitHub の PR を URL と一覧から開き、差分と指摘および CI を表示した。Codex の下書きに追記し、セッションに紐付けた。試験用 gh へのレビュー送信後に応答を失っても再送せず、検査成功後だけマージを要求し、別セッションと元の作業を保持した",
  );
} catch (error) {
  if (page && !page.isClosed()) {
    logger.error(
      (await page.locator("body").innerText()).slice(0, DIAGNOSTIC_CHARS),
    );
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, "github-browser-failure.png"),
      });
  }
  throw error;
} finally {
  await browser?.close();
  if (service?.store.db.isOpen) service.store.db.close();
  rmSync(scratch, { force: true, recursive: true });
}
