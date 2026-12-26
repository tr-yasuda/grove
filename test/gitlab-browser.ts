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
      return dispatchDesktopRequest(handlers, key, args);
    },
  );
  await renderer.addInitScript(() => {
    const listeners = new Set<(id: string) => void>();
    window.gitlabBrowserSignal = (id) => {
      for (const listener of listeners) listener(id);
    };
    window.grove = {
      invoke: window.gitlabBrowserInvoke,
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
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "draft" + id && window.gitlabDraftStorageFailure)
          throw new DOMException(
            "Fixture draft storage failure",
            window.gitlabDraftStorageFailure,
          );
        setItem.call(this, key, value);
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
        (id) => localStorage.getItem("draft" + id),
        session.id,
      ),
      JSON.stringify(initialDraft),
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
  assert.equal(await prompt.inputValue(), draft);
  assert.equal(
    await renderer.evaluate(() => document.documentElement.scrollWidth),
    780,
  );
  assert.deepEqual(outside, []);
  assert.ok(!calls.includes("run"));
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
