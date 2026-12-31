import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-compare-editor-file-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const activePath = "current/価格.txt";
const targetPath = "archive/価格.txt";
const longPath = [
  ...Array.from(
    { length: 10 },
    (_, index) => `region-${index}-` + "quarterly-price-report-".repeat(7),
  ),
  "quarterly-reference.txt",
].join("/");
const saved = "current price: 100";
const reference = "archived price: 80";
const screenshots = process.env.GROVE_COMPARE_EDITOR_FILE_SCREENSHOTS;
const errors: string[] = [];

async function openEditor(page: Page, sessionId: string, locale: "ja" | "en") {
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  const handlers = {
    ...service.api,
    choose: async () => undefined,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  await page.exposeFunction("invoke", (operation: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, operation, args),
  );
  await page.addInitScript(
    ({ sessionId, path, locale }) => {
      localStorage.setItem("grove.locale", locale);
      localStorage.setItem("current", JSON.stringify(sessionId));
      localStorage.setItem("selected", JSON.stringify(path));
      localStorage.setItem("editing", "true");
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { sessionId, path: activePath, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
}

test("編集中の本文と選んだ同名ファイルを比較し、同じ位置から編集を続ける", async () => {
  try {
    for (const [path, content] of [
      [activePath, saved],
      [targetPath, reference],
      [longPath, "long path reference"],
      ["backup/価格.txt", "backup price: 60"],
    ]) {
      await mkdir(dirname(join(repo, path)), { recursive: true });
      await writeFile(join(repo, path), content + "\n");
    }
    await writeFile(join(repo, "binary.txt"), Buffer.from([0, 1, 2]));
    await writeFile(join(repo, "large.txt"), "size fixture\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repo, "価格の比較");
    const other = await service.api.create(repo, "別の作業ツリー");
    await writeFile(join(other.cwd, targetPath), "Price in another worktree\n");
    await truncate(join(session.cwd, "large.txt"), 8 * 1024 * 1024 + 1);

    const page = await browser.newPage({
      viewport: { width: 1240, height: 780 },
    });
    await openEditor(page, session.id, "ja");
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    const currentLine = editor.locator(".view-line").first();
    await page.getByText("保存済み", { exact: true }).waitFor();
    await currentLine.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" draft");
    await editor.getByText(saved + " draft", { exact: true }).waitFor();

    await page.getByRole("button", { name: "このファイルの操作" }).click();
    await page
      .getByRole("searchbox", { name: "ファイルの操作を検索" })
      .fill("比較");
    await page
      .getByRole("button", { name: "別のファイルと比較" })
      .press("Enter");
    const dialog = page.getByRole("dialog", { name: "別のファイルと比較" });
    const picker = dialog.getByRole("combobox", { name: "比較するファイル" });
    assert(await picker.evaluate((input) => input === document.activeElement));
    await picker.fill("価格");
    const results = dialog
      .getByRole("listbox")
      .and(page.locator('[aria-busy="false"]'));
    await results
      .getByRole("option", { name: targetPath, exact: true })
      .waitFor();
    const paths = (await results.getByRole("option").allTextContents()).sort();
    assert.deepEqual(paths, [targetPath, "backup/価格.txt"]);
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-ja-picker.png` });
    await results
      .getByRole("option", { name: targetPath, exact: true })
      .click();
    await dialog.getByText("archived price: 80", { exact: true }).waitFor();
    await dialog.getByText(saved + " draft", { exact: true }).waitFor();
    assert.equal(
      await dialog.getByText("backup price: 60", { exact: true }).count(),
      0,
    );
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-ja-diff.png` });

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(
      await editor.evaluate((host) => host.contains(document.activeElement)),
    );
    await page.keyboard.press("Control+z");
    await editor.getByText(saved, { exact: true }).waitFor();
    await page.keyboard.insertText(" after undo");
    await editor.getByText(saved + " after undo", { exact: true }).waitFor();

    await page.keyboard.press("Shift+Home");
    await page
      .getByRole("button", { name: "別のファイルと比較" })
      .press("Enter");
    await picker.fill(targetPath);
    await results
      .getByRole("option", { name: targetPath, exact: true })
      .waitFor();
    await picker.press("Enter");
    await dialog.getByText(saved + " after undo", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.insertText("Replaced selection");
    await editor.getByText("Replaced selection", { exact: true }).waitFor();
    assert.equal(
      (await currentLine.textContent())?.replace(/\u00a0/g, " "),
      "Replaced selection",
    );
    assert.equal(
      await readFile(join(session.cwd, activePath), "utf8"),
      saved + "\n",
    );
    assert.equal(
      await readFile(join(session.cwd, targetPath), "utf8"),
      reference + "\n",
    );
    await page.close();

    const english = await browser.newPage({
      viewport: { width: 430, height: 470 },
    });
    await openEditor(english, session.id, "en");
    await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await english
      .getByRole("button", { name: "Actions for this file" })
      .click();
    await english
      .getByRole("searchbox", { name: "Search file actions" })
      .fill("別のファイルと比較");
    await english
      .getByRole("button", { name: "Compare with another file" })
      .press("Enter");
    const englishDialog = english.getByRole("dialog", {
      name: "Compare with another file",
    });
    const englishPicker = englishDialog.getByRole("combobox", {
      name: "File to compare",
    });
    const englishResults = englishDialog
      .getByRole("listbox")
      .and(english.locator('[aria-busy="false"]'));
    await englishPicker.fill("binary");
    await englishResults.getByRole("option", { name: "binary.txt" }).waitFor();
    await englishPicker.press("Enter");
    await englishDialog
      .getByRole("alert")
      .filter({ hasText: /binary.txt.*UTF-8/ })
      .waitFor();
    assert.equal(await englishPicker.inputValue(), "binary");
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-error.png` });
    await englishPicker.fill("large");
    await englishResults.getByRole("option", { name: "large.txt" }).waitFor();
    await englishPicker.press("Enter");
    await englishDialog
      .getByRole("alert")
      .filter({ hasText: /large.txt.*8 MiB/ })
      .waitFor();

    await englishPicker.fill("");
    const ime = await english.context().newCDPSession(english);
    await ime.send("Input.imeSetComposition", {
      text: "価格",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await englishResults
      .getByRole("option", { name: targetPath, exact: true })
      .waitFor();
    await englishPicker.dispatchEvent("keydown", {
      key: "Enter",
      isComposing: true,
    });
    assert(await englishPicker.isVisible());
    await ime.send("Input.insertText", { text: "価格" });
    await englishPicker.fill(targetPath);
    await englishResults
      .getByRole("option", { name: targetPath, exact: true })
      .waitFor();
    await englishPicker.press("Enter");
    await englishDialog.getByText(reference, { exact: true }).waitFor();
    assert.equal(
      await englishDialog
        .getByText("Price in another worktree", { exact: true })
        .count(),
      0,
    );
    const chooseAgain = englishDialog.getByRole("button", {
      name: "Choose another comparison file",
    });
    assert(
      await chooseAgain.evaluate((button) => button === document.activeElement),
    );
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-diff.png` });
    await chooseAgain.press("Enter");
    assert(
      await englishPicker.evaluate((input) => input === document.activeElement),
    );
    await englishPicker.fill("quarterly-reference.txt");
    await englishResults
      .getByRole("option", { name: longPath, exact: true })
      .waitFor();
    await englishPicker.press("Enter");
    const caption = englishDialog.getByText(`Saved · ${longPath}`, {
      exact: false,
    });
    await caption.waitFor();
    assert(
      await caption.evaluate(
        (label) => label.clientHeight < label.scrollHeight,
      ),
    );
    const currentCaption = englishDialog.getByText(`Editor · ${activePath}`, {
      exact: false,
    });
    assert(
      await currentCaption.evaluate(
        (label) => label.clientHeight >= label.scrollHeight,
      ),
    );
    await englishDialog
      .getByText("long path reference", { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor();
    await englishDialog
      .getByText(saved, { exact: true })
      .filter({ visible: true })
      .first()
      .waitFor();
    for (let tab = 0; tab < 12; tab++) {
      if (await caption.evaluate((label) => label === document.activeElement))
        break;
      await english.keyboard.press("Shift+Tab");
    }
    assert(await caption.evaluate((label) => label === document.activeElement));
    await english.keyboard.press("End");
    await english.waitForFunction(
      (label) => label.scrollTop + label.clientHeight >= label.scrollHeight - 1,
      await caption.elementHandle(),
    );
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en-long-path.png` });
    await english.keyboard.press("Escape");
    await englishDialog.waitFor({ state: "hidden" });
    assert(
      await english
        .locator(".gc-file-host")
        .evaluate((host) => host.contains(document.activeElement)),
    );
    assert.deepEqual(errors, []);
  } catch (error) {
    const page = browser.contexts().at(-1)?.pages().at(-1);
    if (screenshots && page)
      await page
        .screenshot({ path: `${screenshots}-failure.png` })
        .catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
