import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-commit-comparison-"));
const repo = join(scratch, "repo");
const screenshots = process.env.GROVE_GIT_REVISION_SCREENSHOTS;
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();

try {
  await mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  function commit(subject: string) {
    git("add", "-A");
    git(...testGitIdentity, "commit", "-qm", subject);
    return git("rev-parse", "HEAD");
  }
  git("init", "-qb", "main", "--template=");
  git("config", "core.autocrlf", "false");
  await Promise.all(
    ["old", "new", "older"].map((path) => mkdir(join(repo, path))),
  );
  const oldPath = "old/rates [JP].txt";
  const newPath = "new/rates [JP].txt";
  const remaining = "Local rates\n".repeat(14);
  await writeFile(join(repo, oldPath), "Base rate\n" + remaining);
  await writeFile(join(repo, "old/archive.txt"), "Archived rate\n");
  await writeFile(join(repo, "draft.txt"), "Committed draft\n");
  await writeFile(join(repo, "new/endings.txt"), "First\r\nSecond\nThird\n");
  const bytes = new Uint8Array(262);
  await writeFile(join(repo, "payload.bin"), bytes);
  const linked = commit("Linked commit");
  git("update-index", "--add", "--cacheinfo", "160000", linked, "mixed.bin");
  git(...testGitIdentity, "commit", "-qm", "Base rates");
  const before = git("rev-parse", "HEAD");
  const reviewPoint = git("rev-parse", "HEAD^{tree}");
  git(...testGitIdentity, "tag", "-a", "release", "-m", "Past release");
  git("mv", oldPath, newPath);
  await writeFile(join(repo, newPath), "Reduced rate\n" + remaining);
  await rm(join(repo, "old/archive.txt"));
  await writeFile(join(repo, "older/rates.txt"), "Nearby directory\n");
  await writeFile(join(repo, "new/added.txt"), "New rate\n");
  await writeFile(join(repo, "new/endings.txt"), "First\nSecond\r\nThird\n");
  bytes[2] = 255;
  bytes[260] = 127;
  await writeFile(join(repo, "payload.bin"), bytes);
  git("rm", "--cached", "mixed.bin");
  await writeFile(join(repo, "mixed.bin"), Uint8Array.of(0, 255));
  const after = commit("Reduced rates");
  git("branch", "incoming");
  await writeFile(join(repo, newPath), "Later rate\n" + remaining);
  bytes[127] = 128;
  await writeFile(join(repo, "payload.bin"), bytes);
  const moved = commit("Later rates");
  const session = await service.api.create(repo, "料金の見直し");
  await writeFile(join(session.cwd, "draft.txt"), "Draft for review\n");
  const worktreeHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: session.cwd,
    encoding: "utf8",
  }).trim();

  const page = await browser.newPage({
    viewport: { width: 1300, height: 800 },
  });
  page.setDefaultTimeout(8_000);
  const pageErrors: string[] = [];
  const writes: string[] = [];
  let holdDeletedFile = false;
  const deletedFileRead = deferred<void>();
  const releaseDeletedFile = deferred<void>();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      if (["markReviewed", "send", "write"].includes(method))
        writes.push(method);
      const result: unknown = await dispatchDesktopRequest(
        handlers,
        method,
        args,
      );
      if (
        holdDeletedFile &&
        method === "gitRevisionContents" &&
        args[3] === "old/archive.txt"
      ) {
        deletedFileRead.resolve();
        await releaseDeletedFile.promise;
      }
      return result;
    },
  );
  await page.addInitScript((id) => {
    localStorage.setItem("current", JSON.stringify(id));
    window.grove = {
      invoke: async (method, ...args) => {
        const reply = await window.invoke(method, ...args);
        if (method === "gitRevisionContents" && args[3] === "old/archive.txt") {
          const dataset = document.documentElement.dataset;
          dataset.archiveReplies = String(
            Number(dataset.archiveReplies ?? 0) + 1,
          );
        }
        return reply;
      },
      on: () => () => {},
    };
  }, session.id);
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page
    .locator(".modified .view-lines .view-line")
    .getByText("Draft for review", { exact: true })
    .click();
  await page.keyboard.press("Alt+c");
  const draft = page.locator("#gc-comment");
  const draftText = "料金レビューの下書き";
  await draft.fill(draftText);
  const reviewPointKey = `grove.lastReview.${session.id}`;
  await page.evaluate(
    ([key, value]) => localStorage.setItem(key, value),
    [reviewPointKey, reviewPoint],
  );

  const jaTitle = "Git のコミットを比較";
  const open = page.getByRole("button", { name: jaTitle, exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: jaTitle });
  const compositionHandled = await dialog
    .getByRole("textbox", { name: "比較元のコミット ID" })
    .evaluate((input) =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  assert.equal(compositionHandled, false);
  await dialog
    .getByRole("combobox", { name: "比較元", exact: true })
    .selectOption("refs/tags/release");
  await dialog
    .getByRole("combobox", { name: "比較先", exact: true })
    .selectOption("refs/heads/incoming");
  const compare = dialog.getByRole("button", { name: "比較する", exact: true });
  await compare.click();
  await dialog.getByText(before, { exact: true }).waitFor();
  await dialog.getByText(after, { exact: true }).waitFor();
  const filter = dialog.getByRole("textbox", {
    name: "ファイルまたはフォルダー",
  });
  const files = dialog.getByRole("combobox", { name: "変更ファイル" });
  await filter.fill("old/");
  assert.equal(await files.getByRole("option").count(), 2);
  await files.selectOption({ label: `改名 · ${oldPath} → ${newPath}` });
  await dialog.locator(".original .view-line").getByText("Base rate").waitFor();
  await dialog
    .locator(".modified .view-line")
    .getByText("Reduced rate")
    .waitFor();

  if (screenshots)
    await page.screenshot({ path: join(screenshots, "git-revisions-ja.png") });
  git("update-ref", "refs/heads/incoming", moved);
  await filter.fill("mixed.bin");
  await dialog.getByText(linked, { exact: true }).waitFor();
  await dialog.getByText("FF", { exact: true }).waitFor();
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "git-mixed-ja.png") });
  await filter.fill("payload.bin");
  await dialog.getByText("2 バイトが異なります。").waitFor();
  await dialog.getByRole("button", { name: "次の差分ページ" }).click();
  await dialog.getByText("0x100–0x105", { exact: false }).waitFor();
  await dialog
    .locator("tr[aria-current=location]")
    .getByText("7F", { exact: true })
    .waitFor();
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "git-bytes-ja.png") });
  await filter.fill("old/");
  await files.selectOption({ label: "削除 · old/archive.txt" });
  await dialog
    .locator(".original .view-line")
    .getByText("Archived rate")
    .waitFor();
  await filter.fill("new/");
  await files.selectOption({ label: "変更 · new/endings.txt" });
  await dialog
    .getByText("本文の違いは改行コードだけです。", { exact: false })
    .waitFor();
  await files.selectOption({ label: "追加 · new/added.txt" });
  await dialog.locator(".modified .view-line").getByText("New rate").waitFor();
  await files.selectOption({ label: `改名 · ${oldPath} → ${newPath}` });
  await dialog
    .locator(".modified .view-line")
    .getByText("Reduced rate")
    .waitFor();
  await compare.click();
  await dialog.getByText(moved, { exact: true }).waitFor();
  await files.selectOption({ label: `改名 · ${oldPath} → ${newPath}` });
  await dialog
    .locator(".modified .view-line")
    .getByText("Later rate")
    .waitFor();

  const earlierArchiveReplies = await page.evaluate(() =>
    Number(document.documentElement.dataset.archiveReplies ?? 0),
  );
  holdDeletedFile = true;
  await filter.fill("");
  await files.selectOption({ label: "削除 · old/archive.txt" });
  await Promise.race([
    deletedFileRead.promise,
    delay(8_000, undefined, { ref: false }).then(() =>
      assert.fail("削除ファイルの照会を受信できませんでした。"),
    ),
  ]);
  await files.selectOption({ label: `改名 · ${oldPath} → ${newPath}` });
  await dialog
    .locator(".modified .view-line")
    .getByText("Later rate")
    .waitFor();
  releaseDeletedFile.resolve();
  await page.waitForFunction(
    (previous) =>
      Number(document.documentElement.dataset.archiveReplies ?? 0) > previous,
    earlierArchiveReplies,
  );
  assert.equal(await dialog.getByText("Archived rate").count(), 0);
  await dialog
    .locator(".modified .view-line")
    .getByText("Later rate")
    .waitFor();

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(
    await open.evaluate((button) => button === document.activeElement),
    true,
  );
  assert.equal(await draft.inputValue(), draftText);
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), reviewPointKey),
    reviewPoint,
  );

  await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
  await page.setViewportSize({ width: 560, height: 720 });
  await page.reload();
  await page.getByRole("button", { name: "Command palette" }).click();
  const commands = page.getByRole("dialog", { name: "Command palette" });
  await commands.getByRole("combobox").fill("Compare Git commits");
  await commands.getByRole("option", { name: /Compare Git commits/ }).waitFor();
  await page.keyboard.press("Enter");
  const english = page.getByRole("dialog", { name: "Compare Git commits" });
  await english
    .getByRole("combobox", { name: "Base", exact: true })
    .selectOption("oid");
  const baseCommitId = english.getByRole("textbox", { name: "Base commit ID" });
  await baseCommitId.fill(before.slice(0, 12));
  await english
    .getByRole("combobox", { name: "Target", exact: true })
    .selectOption("refs/heads/incoming");
  await baseCommitId.press("Enter");
  await english.getByText(before, { exact: true }).waitFor();
  await english.getByText(moved, { exact: true }).waitFor();
  const scope = english.getByRole("textbox", { name: "File or folder" });
  await scope.fill("payload.bin");
  await english.getByText("3 byte offsets differ.").waitFor();
  await english
    .getByRole("region", { name: "Byte comparison table" })
    .scrollIntoViewIfNeeded();
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "git-bytes-en.png") });
  assert(
    await english
      .locator("section.dialog")
      .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
  );
  await page.setViewportSize({ width: 400, height: 640 });
  await scope.fill(newPath);
  const diffEditor = english.locator(".monaco-diff-editor").first();
  await diffEditor.waitFor();
  await diffEditor.scrollIntoViewIfNeeded();
  await page.waitForFunction(
    (element) => element && element.getBoundingClientRect().height >= 80,
    await diffEditor.elementHandle(),
  );

  await english
    .locator(".modified .view-line")
    .getByText("Later rate")
    .waitFor();
  assert.equal(
    await english
      .locator("section.dialog")
      .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
    true,
  );
  assert(
    await english
      .getByRole("combobox", { name: "Changed file" })
      .evaluate((control) => {
        const label = control.closest("label");
        return (
          label !== null &&
          control.getBoundingClientRect().width >=
            label.getBoundingClientRect().width - 1
        );
      }),
  );
  if (screenshots)
    await page.screenshot({
      path: join(screenshots, "git-revisions-en-narrow.png"),
    });

  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: session.cwd,
      encoding: "utf8",
    }).trim(),
    worktreeHead,
  );
  assert.equal(
    await readFile(join(session.cwd, "draft.txt"), "utf8"),
    "Draft for review\n",
  );
  assert.deepEqual(writes, []);
  assert.deepEqual(pageErrors, []);
  logger.info(
    "OK: コミット比較でタグ・ブランチ・ID、改名・追加・削除、参照更新、下書き、日英表示を確認",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
