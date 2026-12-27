import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Service } from "../src/service.ts";
import { logger } from "../src/platform/logger.ts";
import { deferred } from "./deferred.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-git-origin-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  const file = "billing.txt";
  writeFileSync(join(repo, file), "Rules\nold surcharge\nretained rate\n");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Add billing rules");
  const initialCommit = git("rev-parse", "HEAD").toString().trim();
  const session = await service.api.create(repo, "請求ルールのレビュー");
  writeFileSync(join(session.cwd, "notes.txt"), "Billing notes\n");
  writeFileSync(
    join(session.cwd, file),
    "Rules\nretained rate\nlocal discount\n",
  );

  const page = await browser.newPage({
    viewport: { width: 1360, height: 840 },
  });
  const screenshotDir = process.env.GROVE_GIT_ORIGIN_SCREENSHOTS;
  page.setDefaultTimeout(7_000);
  const pageErrors: string[] = [];
  const lookupHeld = deferred<void>();
  const releaseLookup = deferred<void>();
  let holdLookup = false;
  let patchRequests = 0;
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, method), method);
      const operation: unknown = Reflect.get(service.api, method);
      assert(typeof operation === "function", method);
      if (method === "commitOriginPatch") patchRequests++;
      const result: unknown = await Reflect.apply(operation, service.api, args);
      if (method === "lineOrigin" && holdLookup) {
        lookupHeld.resolve();
        await releaseLookup.promise;
      }
      return result;
    },
  );
  await page.addInitScript((id) => {
    if (localStorage.getItem("current") === null)
      localStorage.setItem("current", JSON.stringify(id));
    window.grove = {
      invoke: async (method, ...args) => {
        const result = await window.invoke(method, ...args);
        if (method === "lineOrigin") {
          const state = document.documentElement.dataset;
          state.originReplies = String(Number(state.originReplies ?? 0) + 1);
        }
        return result;
      },
      on: () => () => {},
    };
  }, session.id);

  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  const inspect = page.getByRole("button", { name: "行の由来", exact: true });
  const panel = page.getByRole("region", { name: "行の由来" });
  const uncommitted = panel.getByText(
    "この行には未コミットの変更が含まれています。",
  );
  await page.getByTitle("統合表示", { exact: true }).click();
  const deletedLine = page
    .locator(".monaco-diff-editor:not(.side-by-side) .view-lines.line-delete")
    .filter({ hasText: "old surcharge" });
  await deletedLine.click();
  const deletedLineNotice = page.getByRole("alert").filter({
    hasText:
      "削除した行は左右表示に切り替えて、変更前のペインから選択してください。",
  });
  await deletedLineNotice.waitFor();
  await inspect.click();
  assert.equal(await deletedLineNotice.count(), 1);
  assert.equal(await panel.count(), 0);
  if (screenshotDir)
    await page.screenshot({
      path: join(screenshotDir, "git-origin-ja-deleted-line.png"),
    });

  const nextChange = page.getByRole("button", { name: "次の変更箇所" });
  await nextChange.click();
  await nextChange.click();
  await inspect.click();
  await panel.getByText(`${file}:3`, { exact: true }).waitFor();
  await uncommitted.waitFor();
  assert.equal(await deletedLineNotice.count(), 0);
  await panel.getByRole("button", { name: "閉じる", exact: true }).click();

  const previousChange = page.getByRole("button", { name: "前の変更箇所" });
  await previousChange.click();
  await deletedLineNotice.waitFor();
  await inspect.click();
  assert.equal(await deletedLineNotice.count(), 1);
  assert.equal(await panel.count(), 0);

  await previousChange.click();
  await previousChange.click();
  await page.keyboard.press("Shift");
  assert.equal(await deletedLineNotice.count(), 1);
  await page.keyboard.press("ArrowDown");
  await inspect.click();
  await panel.getByText(`${file}:3`, { exact: true }).waitFor();
  await uncommitted.waitFor();
  assert.equal(await deletedLineNotice.count(), 0);
  await panel.getByRole("button", { name: "閉じる", exact: true }).click();

  await page.getByTitle("左右に並べる", { exact: true }).click();
  await deletedLineNotice.waitFor({ state: "hidden" });

  const oldSide = page.locator(".original .view-lines .view-line");
  await oldSide.filter({ hasText: "old surcharge" }).click();
  await page.keyboard.press("Alt+c");
  const draft = page.locator("#gc-comment");
  const draftText = "割増料金の根拠を確認する";
  await draft.fill(draftText);
  await inspect.click();
  await panel.getByText("Add billing rules", { exact: true }).waitFor();
  await panel.getByText(initialCommit, { exact: true }).waitFor();
  await panel.getByRole("button", { name: "コミットの差分を表示" }).click();
  const patch = panel.getByLabel("コミットの差分");
  assert.match((await patch.textContent()) ?? "", /^\+old surcharge$/m);
  await panel.getByRole("button", { name: "コミットの差分を隠す" }).click();
  await patch.waitFor({ state: "hidden" });
  await panel.getByRole("button", { name: "コミットの差分を表示" }).click();
  await patch.waitFor();
  assert.equal(patchRequests, 1);
  assert.equal(await oldSide.filter({ hasText: "old surcharge" }).count(), 1);
  if (screenshotDir)
    await page.screenshot({ path: join(screenshotDir, "git-origin-ja.png") });

  await panel
    .getByRole("button", { name: "閉じる", exact: true })
    .press("Enter");
  await panel.waitFor({ state: "hidden" });
  await page.locator(".original :focus").waitFor({ state: "attached" });
  assert.equal(await draft.inputValue(), draftText);

  const newSide = page.locator(".modified .view-lines .view-line");
  await newSide.filter({ hasText: "local discount" }).click();
  await inspect.press("Enter");
  await uncommitted.waitFor();
  if (screenshotDir)
    await page.screenshot({
      path: join(screenshotDir, "git-origin-ja-uncommitted.png"),
    });

  await newSide.filter({ hasText: "retained rate" }).click();
  await inspect.click();
  await panel.getByText(initialCommit, { exact: true }).waitFor();

  holdLookup = true;
  await inspect.click();
  await Promise.race([
    lookupHeld.promise,
    delay(7_000, undefined, { ref: false }).then(() =>
      assert.fail("由来照会を受信できませんでした。"),
    ),
  ]);
  await page.getByTestId("change").filter({ hasText: "notes.txt" }).click();
  await newSide.filter({ hasText: "Billing notes" }).waitFor();
  await panel.waitFor({ state: "hidden" });
  releaseLookup.resolve();
  await page.waitForFunction(
    () => document.documentElement.dataset.originReplies === "6",
  );
  assert.equal(await panel.count(), 0);

  await page.getByTestId("change").filter({ hasText: file }).click();
  assert.equal(await draft.inputValue(), draftText);
  await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.reload();
  await oldSide.filter({ hasText: "old surcharge" }).click();
  await page.getByRole("button", { name: "Line origin", exact: true }).click();
  const englishPanel = page.getByRole("region", { name: "Line origin" });
  await englishPanel.getByText("Add billing rules", { exact: true }).waitFor();
  await englishPanel.getByRole("button", { name: "Show commit diff" }).click();
  await englishPanel.getByLabel("Commit diff").waitFor();
  if (screenshotDir)
    await page.screenshot({
      path: join(screenshotDir, "git-origin-en-narrow.png"),
    });
  assert.equal(await draft.inputValue(), draftText);
  assert.deepEqual(pageErrors, []);
  logger.info(
    "OK: レビューの行の由来、未コミット行、差分、下書き、遅延応答、日英の表示",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
