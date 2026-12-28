import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import {
  gitLabComment,
  gitLabDeleted,
  gitLabFixture,
  gitLabFixtureRepo,
  gitLabMr,
  gitLabNewPath,
  gitLabOldPath,
  gitLabOutdated,
  gitLabTitle,
} from "./fixtures/gitlabApi.ts";

declare global {
  interface Window {
    gitlabBrowserInvoke: Window["grove"]["invoke"];
    gitlabBrowserSignal: (id: string) => void;
    gitlabDraftStorageFailure?: "QuotaExceededError" | "SecurityError";
    finishGitLabDraftWrite?: () => void;
    gitlabHistoryCursor?: number;
  }
}

const scratch = mkdtempSync(join(tmpdir(), "grove-gitlab-browser-"));
const originalFetch = globalThis.fetch;
const screenshots = process.env.GROVE_GITLAB_SCREENSHOTS;
const initialDraft = "設定のテストも更新してください。";
const calls: string[] = [];
const outside: string[] = [];
const { repo, git } = gitLabFixtureRepo(scratch);
const fixture = gitLabFixture();
let browser: Browser | undefined;
let page: Page | undefined;
let service: Service | undefined;
try {
  process.env.ADE_WORKTREES = join(scratch, "trees");
  globalThis.fetch = fixture.fetch;
  browser = await launchChromium();
  const renderer = await browser.newPage({
    viewport: { width: 1100, height: 740 },
  });
  page = renderer;
  await renderer.route(/^https?:\/\//, async (route) => {
    outside.push(new URL(route.request().url()).origin);
    await route.abort();
  });
  const backend = new Service(join(scratch, "sessions.sqlite"), (id) => {
    void renderer
      .evaluate((changed) => window.gitlabBrowserSignal(changed), id)
      .catch(() => {});
  });
  service = backend;
  const handlers = {
    ...backend.api,
    flushDraftStorage: () => {},
    reloadRenderer: () => renderer.reload().then(() => {}),
    setDialogLanguage: () => {},
    pluginCatalog: async () => {
      throw Error("予期しないカタログ取得");
    },
    choose: async () => repo,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  await renderer.exposeFunction(
    "gitlabBrowserInvoke",
    async (key: string, ...args: unknown[]) => {
      calls.push(key);
      assert.notEqual(key, "run");
      assert.notEqual(key, "submitPrompt");
      return dispatchDesktopRequest(handlers, key, args);
    },
  );
  await renderer.addInitScript(() => {
    const listeners = new Set<(id: string) => void>();
    window.gitlabBrowserSignal = (id) => {
      for (const listener of listeners) listener(id);
    };
    window.grove = {
      invoke(key, ...args) {
        if (key === "detail" && typeof args[1] === "number")
          window.gitlabHistoryCursor = args[1];
        return window.gitlabBrowserInvoke(key, ...args);
      },
      on(receive) {
        listeners.add(receive);
        return () => listeners.delete(receive);
      },
    };
  });
  const before = git("status", "--porcelain");
  await renderer.goto(new URL("../dist/index.html", import.meta.url).href);
  await renderer.getByRole("textbox", { name: "Git リポジトリ" }).fill(repo);
  await renderer
    .getByRole("textbox", { name: "セッション名" })
    .fill("設定変更のレビュー");
  await renderer
    .getByRole("button", { name: "セッションを作成", exact: true })
    .click();
  const prompt = renderer.getByRole("textbox", {
    name: /^(Codex への依頼|Request for Codex)$/,
  });
  await prompt.fill(initialDraft);
  await renderer
    .locator('[data-testid="prompt"][data-draft-save-state="saved"]')
    .waitFor();
  const session = backend.api.list()[0];
  assert.ok(session);
  const open = renderer.getByRole("button", { name: "GitLab", exact: true });
  await open.focus();
  await renderer.keyboard.press("Enter");
  const panel = renderer.getByRole("region", { name: "GitLab", exact: true });
  const number = panel.getByRole("textbox", { name: /^(MR 番号|MR number)$/ });
  await number.fill("7");
  assert.deepEqual(fixture.paths, []);
  await panel.getByText(gitLabMr, { exact: true }).waitFor();
  await number.press("Enter");
  const heading = panel.getByRole("heading", { name: new RegExp(gitLabTitle) });
  await heading.waitFor();
  const current = panel.getByRole("checkbox", {
    name: gitLabComment,
    exact: true,
  });
  const deleted = panel.getByRole("checkbox", {
    name: gitLabDeleted,
    exact: true,
  });
  await current.waitFor();
  await panel.getByText(gitLabOutdated, { exact: true }).waitFor();
  assert.equal(
    await panel.getByRole("checkbox", { name: gitLabOutdated }).count(),
    0,
  );
  await panel.getByRole("button", { name: /変更ファイル/ }).click();
  await panel
    .getByText(`${gitLabOldPath} → ${gitLabNewPath}`, { exact: true })
    .click();
  await panel.getByText(/\+export const defaultLocale/).waitFor();
  if (screenshots)
    await renderer.screenshot({ path: screenshots + "-diff-ja.png" });
  await panel.getByRole("button", { name: /行の会話/ }).click();
  await current.check();
  await deleted.check();
  if (screenshots)
    await renderer.screenshot({ path: screenshots + "-review-ja.png" });
  const add = panel.getByRole("button", { name: "修正依頼の下書きに追加" });
  const reviewStorageKey = "grove.lastReview." + session.id;
  await renderer.evaluate(
    ({ key, id }) => {
      localStorage.setItem(key, JSON.stringify("a".repeat(40)));
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (
          this.name === "prompts" &&
          key === "draft" + id &&
          window.gitlabDraftStorageFailure
        )
          throw new DOMException(
            "Fixture draft storage failure",
            window.gitlabDraftStorageFailure,
          );
        return put.call(this, value, key);
      };
    },
    { key: reviewStorageKey, id: session.id },
  );
  for (const failure of ["QuotaExceededError", "SecurityError"] as const) {
    await renderer.evaluate((failure) => {
      window.gitlabDraftStorageFailure = failure;
    }, failure);
    await add.click();
    await panel
      .getByRole("alert")
      .filter({ hasText: /空き容量と保存権限/ })
      .waitFor();
    assert.ok(await current.isChecked());
    assert.ok(await deleted.isChecked());
    assert.equal(
      await renderer.evaluate(
        (key) => localStorage.getItem(key),
        reviewStorageKey,
      ),
      JSON.stringify("a".repeat(40)),
    );
    assert.equal(
      await renderer.evaluate(
        (id) =>
          JSON.parse(
            localStorage.getItem("grove.prompt.copy.draft" + id) ?? "null",
          )?.text,
        session.id,
      ),
      initialDraft,
    );
  }
  await renderer.evaluate(() => {
    delete window.gitlabDraftStorageFailure;
  });
  await deleted.uncheck();
  await add.focus();
  await renderer.keyboard.press("Enter");
  await prompt.waitFor();
  const draft = await prompt.inputValue();
  assert.ok(draft.startsWith(initialDraft + "\n\n"));
  assert.ok(draft.includes(gitLabMr + "#note_24"));
  assert.ok(draft.includes(gitLabComment));
  assert.ok(!draft.includes(gitLabOutdated));
  assert.ok(await prompt.evaluate((input) => document.activeElement === input));
  assert.equal(git("status", "--porcelain"), before);

  const earlierMessage = "移動先を特定する過去の依頼";
  const laterMessage = "まだ表示しない後続の応答";
  const earlier = backend.store.log(session.id, "user", earlierMessage);
  backend.store.log(session.id, "assistant", laterMessage);
  await open.click();
  await number.fill("7");
  await number.press("Enter");
  await heading.waitFor();
  await deleted.check();

  await renderer.evaluate((id) => {
    const transaction = IDBTransaction.prototype;
    const completed = Object.getOwnPropertyDescriptor(
      transaction,
      "oncomplete",
    );
    if (!completed?.set)
      throw Error("IndexedDB の完了通知に試験を接続できません。");
    const setListener = completed.set;
    Object.defineProperty(transaction, "oncomplete", {
      ...completed,
      set(this: IDBTransaction, listener: EventListener | null) {
        if (
          !listener ||
          this.db.name !== "grove-prompt-recovery.draft" + id ||
          this.mode !== "readwrite"
        ) {
          setListener.call(this, listener);
          return;
        }
        setListener.call(this, (event: Event) => {
          window.finishGitLabDraftWrite = () => {
            delete window.finishGitLabDraftWrite;
            Object.defineProperty(transaction, "oncomplete", completed);
            listener.call(this, event);
          };
        });
      },
    });
  }, session.id);
  const previousAppends = calls.filter((key) => key === "gitlabDraft").length;
  await add.click();
  await renderer.waitForFunction(
    () => typeof window.finishGitLabDraftWrite === "function",
  );
  await renderer.keyboard.press("Shift");
  await renderer.keyboard.press("Shift");
  const search = renderer.getByRole("combobox", { name: "すべてを検索" });
  await search.fill(earlierMessage);
  await renderer
    .getByRole("option", { name: new RegExp(earlierMessage) })
    .click();
  await search.waitFor({ state: "hidden" });
  await renderer.waitForFunction(
    (cursor) => window.gitlabHistoryCursor === cursor,
    earlier,
  );
  await renderer.evaluate(() => window.finishGitLabDraftWrite?.());

  await panel
    .getByText("依頼の下書きに追加しました。")
    .waitFor({ timeout: 4_000 });
  assert.equal(await panel.getByRole("alert").count(), 0);
  assert.equal(await deleted.isChecked(), false);
  assert.equal(await add.isEnabled(), false);
  if (screenshots) {
    await renderer.locator("footer.bar output").waitFor({ state: "hidden" });
    await renderer.screenshot({ path: screenshots + "-history-saved-ja.png" });
  }
  await panel.getByRole("button", { name: "履歴に戻る" }).click();
  const draftAfterSearch = await prompt.inputValue();
  assert.ok(draftAfterSearch.startsWith(draft + "\n\n"));
  assert.equal(draftAfterSearch.split(gitLabDeleted).length - 1, 1);
  assert.equal(
    calls.filter((key) => key === "gitlabDraft").length,
    previousAppends + 1,
  );
  const history = renderer.getByRole("log");
  await history.getByText(earlierMessage, { exact: true }).waitFor();
  assert.equal(
    await history.getByText(laterMessage, { exact: true }).count(),
    0,
  );
  if (screenshots) {
    await renderer.locator("footer.bar output").waitFor({ state: "hidden" });
    await renderer.screenshot({ path: screenshots + "-history-draft-ja.png" });
  }

  await renderer.getByTestId("settings").click();
  await renderer
    .getByLabel("言語 / Language", { exact: true })
    .selectOption("en");
  await renderer.locator('html[lang="en"]').waitFor({ state: "attached" });
  await renderer.setViewportSize({ width: 780, height: 660 });
  await open.click();
  await number.fill("7");
  await panel.getByRole("button", { name: "Load MR", exact: true }).click();
  await heading.waitFor();
  await current.check();
  if (screenshots)
    await renderer.screenshot({ path: screenshots + "-review-en-narrow.png" });
  await panel.getByRole("button", { name: "Back to activity" }).click();
  assert.ok(await open.evaluate((button) => document.activeElement === button));
  await prompt
    .and(renderer.locator('[data-draft-save-state="saved"]'))
    .waitFor();
  assert.equal(await prompt.inputValue(), draftAfterSearch);
  assert.equal(
    await renderer.evaluate(() => document.documentElement.scrollWidth),
    780,
  );
  assert.deepEqual(outside, []);
  assert.ok(!calls.includes("run"));
  assert.ok(!calls.includes("submitPrompt"));
} catch (error) {
  if (page && screenshots)
    await page
      .screenshot({ path: screenshots + "-failure.png" })
      .catch(() => {});
  throw error;
} finally {
  globalThis.fetch = originalFetch;
  await browser?.close();
  if (service) {
    await service.shutdown();
    service.store.db.close();
  }
  rmSync(scratch, { force: true, recursive: true });
}
