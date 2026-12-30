import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const profile = await mkdtemp(
  join(tmpdir(), "grove-local-work-items-browser-"),
);
const repo = join(profile, "repo");
const screenshots = process.env.GROVE_LOCAL_WORK_ITEM_SCREENSHOTS;
const oldPath = "rates-before.txt";
const path = "rates-review.txt";
const removed =
  "archive-" + "historical-rates-namespace-".repeat(5) + "2026.txt";
const title = "料金の移行を確認";
const preserved = "unchanged on both sides\n".repeat(20);
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });
process.env.ADE_WORKTREES = join(profile, "worktrees");
const browser = await launchChromium();
const openService = () => new Service(join(profile, "app.sqlite"), () => {});
let service = openService();

async function closeService() {
  await service.shutdown();
  service.store.db.close();
}

try {
  await mkdir(repo);
  git(repo, "init", "-q", "--template=");
  await writeFile(join(repo, oldPath), "Prior rate\n" + preserved);
  await writeFile(join(repo, removed), "Archived rate\n");
  git(repo, "add", ".");
  git(repo, ...testGitIdentity, "commit", "-qm", "料金の基準");
  const session = await service.api.create(repo, "料金のレビュー");
  await rename(join(session.cwd, oldPath), join(session.cwd, path));
  await writeFile(join(session.cwd, path), "Rate during review\n" + preserved);
  await rm(join(session.cwd, removed));
  git(session.cwd, "add", "--", path);
  const stageBefore = git(session.cwd, "ls-files", "--stage");
  const page = await browser.newPage({
    viewport: { width: 1320, height: 840 },
  });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let loseSaveResponse = true;
  const writes: unknown[] = [];
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      const result: unknown = await dispatchDesktopRequest(
        {
          ...service.api,
          flushDraftStorage() {},
          async reloadRenderer() {},
          setDialogLanguage() {},
          async pluginCatalog() {
            return "";
          },
          async choose() {
            return undefined;
          },
          async terminal() {},
          input() {},
          terminalDrained() {},
        },
        method,
        args,
      );
      if (method === "saveLocalWorkItem") {
        writes.push(args[1]);
        if (loseSaveResponse) {
          loseSaveResponse = false;
          throw Error("保存した後で応答を破棄");
        }
      }
      return result;
    },
  );
  await page.addInitScript((id) => {
    localStorage.setItem("current", JSON.stringify(id));
    window.grove = { invoke: window.invoke, on: () => () => {} };
  }, session.id);
  await page.goto(new URL("../dist/index.html", import.meta.url).href);

  const review = page.locator("section.work");
  const changedFiles = page.getByRole("region", { name: "変更ファイル" });
  await changedFiles
    .getByRole("button", { name: /rates-before.txt → rates-review.txt/ })
    .click();
  const originalLine = review
    .locator(".modified .view-lines")
    .getByText("Rate during review", { exact: true });
  await originalLine.click();
  await page.keyboard.press("Alt+c");
  const comment = page.getByPlaceholder("レビューコメントを入力…");
  await comment.fill("作業項目と別のレビュー下書き");
  const openItems = page.getByRole("button", { name: "作業項目", exact: true });
  await openItems.focus();
  await page.keyboard.press("Enter");
  const workItems = page.getByRole("dialog", { name: "作業項目", exact: true });
  const input = workItems.getByRole("textbox", { name: "題名", exact: true });
  assert(await input.evaluate((element) => element === document.activeElement));
  await input.fill(title);
  await page.keyboard.press("Enter");
  await workItems
    .getByRole("alert")
    .getByText(/保存結果を確認できませんでした/)
    .waitFor();
  assert.equal(await input.inputValue(), title);
  await workItems.getByRole("button", { name: "保存を再試行" }).click();
  await workItems.getByRole("heading", { name: title }).waitFor();
  assert.deepEqual(writes[0], writes[1]);
  await page.keyboard.press("Escape");
  await workItems.waitFor({ state: "hidden" });
  assert(
    await openItems.evaluate((element) => element === document.activeElement),
  );
  assert.equal(await comment.inputValue(), "作業項目と別のレビュー下書き");

  await changedFiles.getByRole("button", { name: /archive.*2026.txt/ }).click();
  await review
    .locator(".view-lines")
    .getByText("Archived rate", { exact: true })
    .waitFor();
  await openItems.click();
  await workItems.getByRole("button", { name: "表示中の差分を追加" }).click();
  await workItems
    .getByRole("button", { name: /削除.*archive.*2026.txt/ })
    .waitFor();
  await workItems.getByRole("button", { name: "完了にする" }).click();
  await workItems.getByRole("button", { name: "再開する" }).waitFor();
  if (screenshots) {
    await workItems
      .getByRole("button", { name: /改名.*rates-review.txt/ })
      .click();
    await workItems
      .getByRole("region", { name: "記録したファイルの差分" })
      .getByText("Rate during review", { exact: true })
      .waitFor();
    await workItems.screenshot({ path: screenshots + "-ja.png" });
  }

  loseSaveResponse = true;
  await workItems.getByRole("button", { name: "再開する" }).click();
  await workItems
    .getByRole("alert")
    .getByText(/保存結果を確認できませんでした/)
    .waitFor();
  const writesBeforeRestart = writes.length;
  await rename(join(session.cwd, path), join(session.cwd, "current.txt"));
  await writeFile(join(session.cwd, "current.txt"), "Current unrelated text\n");
  await closeService();
  service = openService();
  await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
  await page.setViewportSize({ width: 630, height: 740 });
  await page.reload();
  const openEnglish = page.getByRole("button", {
    name: "Work items",
    exact: true,
  });
  await openEnglish.click();
  const english = page.getByRole("dialog", { name: "Work items", exact: true });
  await english.getByRole("button", { name: "Check save status" }).click();
  await english.getByRole("heading", { name: title }).waitFor();
  assert.equal(writes.length, writesBeforeRestart);
  await english.getByRole("button", { name: "Mark done" }).click();
  await english.getByRole("button", { name: "Reopen", exact: true }).waitFor();
  await english
    .getByRole("button", {
      name: /Renamed.*rates-before.txt.*rates-review.txt/,
    })
    .click();
  const savedDiff = english.getByRole("region", { name: "Saved file diff" });
  await savedDiff.getByText("Rate during review", { exact: true }).waitFor();
  assert.equal(
    await savedDiff
      .getByText("Current unrelated text", { exact: true })
      .count(),
    0,
  );
  assert(
    await english
      .locator("section.dialog")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  );
  if (screenshots)
    await english.screenshot({ path: screenshots + "-en-narrow.png" });
  const longDiff = english.getByRole("button", {
    name: /Deleted.*archive.*2026.txt/,
  });
  assert(
    await longDiff.evaluate((button) => {
      const path = button.querySelector("span")?.getBoundingClientRect();
      const revisions = button.querySelector("code")?.getBoundingClientRect();
      return (
        !!path &&
        !!revisions &&
        (path.right <= revisions.left + 1 || path.bottom <= revisions.top + 1)
      );
    }),
  );
  await longDiff.click();
  await savedDiff
    .locator(".char-delete")
    .filter({ hasText: "Archived rate" })
    .waitFor();
  await english.getByRole("button", { name: "Reopen", exact: true }).click();
  await english.getByRole("button", { name: "Mark done" }).waitFor();
  const content = english.locator("section.dialog");
  const bounds = await content.boundingBox();
  assert(bounds);
  await page.mouse.move(bounds.x + 15, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 900);
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll("dialog[open] section.dialog")).some(
      (element) =>
        element.scrollHeight > element.clientHeight &&
        element.scrollTop + element.clientHeight >= element.scrollHeight - 2,
    ),
  );
  await page.keyboard.press("Escape");
  await english.waitFor({ state: "hidden" });
  assert(
    await openEnglish.evaluate((element) => element === document.activeElement),
  );
  assert.equal(git(session.cwd, "ls-files", "--stage"), stageBefore);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await closeService();
  await rm(profile, { recursive: true, force: true });
}
