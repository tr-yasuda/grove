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
import { setTimeout } from "node:timers/promises";
import type { Locator } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-file-history-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(repository, "base.txt"), "Base\n");
  const config = "見積.txt text eol=crlf\n";
  writeFileSync(join(repository, ".gitattributes"), config);
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "見積を更新する");
  const absent = (await service.api.inspect(session.id)).rev;

  const path = "見積.txt";
  const historical = "Historical line\n";
  const current = "Current line\r\n";
  const concurrent = "External change\r\n";
  const file = join(session.cwd, path);
  const attributes = join(session.cwd, ".gitattributes");
  const withFilter = config + "見積.txt filter=fixture\n";
  writeFileSync(file, historical);
  const revision = (await service.api.inspect(session.id)).rev;
  const lfsPointer = "version https://git-lfs.github.com/spec/v1";
  writeFileSync(
    file,
    `${lfsPointer}\noid sha256:${"a".repeat(64)}\nsize 123\n`,
  );
  const lfs = (await service.api.inspect(session.id)).rev;
  writeFileSync(attributes, withFilter);
  writeFileSync(file, "Filtered text\n");
  const filtered = (await service.api.inspect(session.id)).rev;
  writeFileSync(attributes, config);
  writeFileSync(file, current);
  await service.api.inspect(session.id);

  let pendingCheck:
    | {
        started: ReturnType<typeof deferred<void>>;
        release: ReturnType<typeof deferred<void>>;
      }
    | undefined;
  function holdCheck() {
    assert.equal(pendingCheck, undefined);
    pendingCheck = { started: deferred<void>(), release: deferred<void>() };
    return pendingCheck;
  }
  async function waitForCheck(pending: Promise<void>) {
    await Promise.race([
      pending,
      setTimeout(8000, undefined, { ref: false }).then(() => {
        throw Error("取り込み前のディスク照合が制限時間内に進みませんでした。");
      }),
    ]);
  }
  const browserErrors: Error[] = [];
  async function openEditor(
    locale: "ja" | "en",
    viewport: { width: number; height: number },
  ) {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => browserErrors.push(error));
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) pendingCheck?.release.resolve();
    });
    page.on("close", () => pendingCheck?.release.resolve());
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        assert(Object.hasOwn(service.api, method), method);
        const operation: unknown = Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        const delay = pendingCheck;
        if (
          method === "checkCheckpointReplacement" &&
          args[0] === session.id &&
          args[2] === path &&
          delay
        ) {
          delay.started.resolve();
          try {
            await waitForCheck(delay.release.promise);
          } finally {
            pendingCheck = undefined;
          }
        }
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript(
      ({ id, path, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, path, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    return page;
  }
  async function selectCheckpoint(
    history: Locator,
    label: string,
    requested: string,
  ) {
    const option = history
      .getByRole("option")
      .filter({ hasText: requested.slice(0, 7) })
      .first();
    await history.getByRole("combobox", { name: label }).selectOption({
      label: await option.innerText(),
    });
  }
  const screenshots = process.env.GROVE_FILE_HISTORY_SCREENSHOTS;
  const page = await openEditor("ja", { width: 1360, height: 800 });
  const code = page.locator(".gc-file-host .view-lines");
  const historyButton = page.getByRole("button", {
    name: "ファイルの変更履歴",
  });
  const history = page.getByRole("dialog", { name: "ファイルの変更履歴" });
  const replaceText = history.getByRole("button", {
    name: "過去の本文で置き換え",
  });

  await historyButton.click();
  await history
    .getByText("本文の違いは改行コードだけです。", { exact: true })
    .waitFor();
  assert.equal(await replaceText.count(), 0);
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "hidden" });
  await code.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("Unsaved line\n");

  async function expectDiffLine(dialog: Locator, text: string) {
    // Monaco can render both sides during the transition to an inline diff.
    await dialog
      .locator(".monaco-diff-editor")
      .getByText(text, { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor();
  }

  async function compareHistoricalText() {
    await historyButton.click();
    await selectCheckpoint(history, "チェックポイント", revision);
    await expectDiffLine(history, "Historical line");
    await expectDiffLine(history, "Current line");
    await expectDiffLine(history, "Unsaved line");
  }

  await compareHistoricalText();
  assert.equal(readFileSync(file, "utf8"), current);
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

  await history
    .getByText("過去の本文 · LF · BOM なし", { exact: true })
    .waitFor();
  await history
    .getByText("現在の編集内容 · CRLF · BOM なし", { exact: true })
    .waitFor();
  const delayedVerification = holdCheck();
  await replaceText.click();
  await waitForCheck(delayedVerification.started.promise);
  try {
    writeFileSync(file, concurrent);
  } finally {
    delayedVerification.release.resolve();
  }
  await history
    .getByRole("alert")
    .filter({ hasText: "ディスク上の内容を照合できません。" })
    .waitFor();
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-changed-on-disk-ja.png` });
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "hidden" });
  assert.equal(
    await historyButton.evaluate((button) => button === document.activeElement),
    true,
  );
  await code.getByText("Unsaved line", { exact: true }).waitFor();
  assert.equal(readFileSync(file, "utf8"), concurrent);

  writeFileSync(file, current);
  await compareHistoricalText();
  writeFileSync(attributes, withFilter);
  await replaceText.click();
  await history
    .getByRole("alert")
    .filter({ hasText: "Git の変換設定があるため" })
    .waitFor();
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "hidden" });
  await code.getByText("Unsaved line", { exact: true }).waitFor();

  writeFileSync(attributes, config);
  await historyButton.click();
  await selectCheckpoint(history, "チェックポイント", filtered);
  await expectDiffLine(history, "Filtered text");
  await history
    .getByText("Git の変換設定があるため", { exact: false })
    .waitFor();
  assert.equal(await replaceText.count(), 0);
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "hidden" });

  await historyButton.click();
  await selectCheckpoint(history, "チェックポイント", lfs);
  await expectDiffLine(history, lfsPointer);
  await history.getByText("Git LFS のポインタです", { exact: false }).waitFor();
  assert.equal(await replaceText.count(), 0);
  await page.keyboard.press("Escape");
  await history.waitFor({ state: "hidden" });

  await compareHistoricalText();
  await replaceText.click();
  await history.waitFor({ state: "hidden" });
  await code.getByText("Historical line", { exact: true }).waitFor();
  assert.equal(readFileSync(file, "utf8"), current);
  await page
    .locator(".gc-file-host :focus")
    .first()
    .waitFor({ state: "attached" });
  await page.keyboard.press("Control+z");
  await code.getByText("Unsaved line", { exact: true }).waitFor();
  await code.getByText("Current line", { exact: true }).waitFor();
  await page.keyboard.press("Control+Shift+z");
  await code.getByText("Historical line", { exact: true }).waitFor();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("保存済み", { exact: true }).waitFor();
  assert.equal(readFileSync(file, "utf8"), "Historical line\r\n");

  writeFileSync(file, current);
  const narrow = await openEditor("en", { width: 430, height: 720 });
  await narrow.getByRole("button", { name: "File history" }).click();
  const englishHistory = narrow.getByRole("dialog", { name: "File history" });
  await selectCheckpoint(englishHistory, "Checkpoint", revision);
  await expectDiffLine(englishHistory, "Historical line");
  await expectDiffLine(englishHistory, "Current line");
  await englishHistory.getByText("Text to copy", { exact: true }).click();
  const copy = englishHistory.getByRole("textbox", {
    name: "Checkpoint text to copy",
  });
  assert.equal(await copy.inputValue(), "Historical line\n");
  await narrow
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"]);
  await copy.focus();
  await narrow.keyboard.press("Home");
  await narrow.keyboard.press("Shift+End");
  await narrow.keyboard.press("Control+c");
  assert.equal(
    await narrow.evaluate(() => navigator.clipboard.readText()),
    "Historical line",
  );
  if (screenshots)
    await narrow.screenshot({ path: `${screenshots}-en-narrow.png` });

  await selectCheckpoint(englishHistory, "Checkpoint", absent);
  await englishHistory
    .getByRole("alert")
    .filter({ hasText: "There was no file at this path at this checkpoint." })
    .waitFor();
  assert.equal(
    await englishHistory
      .getByRole("button", { name: "Replace editor text" })
      .count(),
    0,
  );
  assert.equal(readFileSync(file, "utf8"), current);
  assert.deepEqual(browserErrors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
