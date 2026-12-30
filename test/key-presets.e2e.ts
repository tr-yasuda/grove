import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { expect } from "playwright/test";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test("他の IDE のショートカットを選んで追加し、競合を解消して再読み込み後も使える", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-key-presets-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const browser = await launchChromium();
  try {
    const repository = join(scratch, "repo");
    mkdirSync(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    writeFileSync(join(repository, "source.txt"), "shortcut search fixture\n");
    git("add", "source.txt");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "Key presets");
    const page = await browser.newPage({
      viewport: { width: 1000, height: 720 },
    });
    page.setDefaultTimeout(5_000);
    const errors: string[] = [];
    const terminalInputs: unknown[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        if (method === "terminal") return;
        if (method === "input") {
          terminalInputs.push(args[1]);
          return;
        }
        const operation: unknown =
          Object.hasOwn(service.api, method) &&
          Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript((sessionId) => {
      localStorage.setItem("current", JSON.stringify(sessionId));
      window.grove = { invoke: window.invoke, on: () => () => {} };
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (
          key === "bindings" &&
          document.documentElement.hasAttribute("data-deny-shortcut-save")
        )
          throw new DOMException(
            "Shortcut storage unavailable",
            "SecurityError",
          );
        setItem.call(this, key, value);
      };
    }, session.id);
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.getByTestId("prompt").waitFor();
    const openSettings = () => page.getByTestId("settings").click();
    const settings = page.getByRole("dialog", { name: "設定", exact: true });
    const presets = settings.getByRole("group", {
      name: "他の IDE のショートカット",
      exact: true,
    });
    const commandsKey = presets.getByRole("checkbox", {
      name: "コマンドパレット Ctrl+3",
      exact: true,
    });
    const findKey = presets.getByRole("checkbox", {
      name: "作業ツリー内を検索 Ctrl+Shift+F",
      exact: true,
    });
    const searchKey = presets.getByRole("checkbox", {
      name: "すべてを検索 Ctrl+T",
      exact: true,
    });
    const addShortcuts = presets.getByRole("button", {
      name: "選んだショートカットを追加",
      exact: true,
    });
    const commands = page.getByRole("dialog", {
      name: "コマンドパレット",
      exact: true,
    });
    const search = page.getByRole("dialog", {
      name: "すべてを検索",
      exact: true,
    });
    const worktree = page.getByRole("dialog", {
      name: "作業ツリー内を検索",
      exact: true,
    });
    const closeDialog = async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    };

    await openSettings();
    await expect(presets.getByRole("checkbox")).toHaveCount(3);
    await commandsKey.focus();
    await page.keyboard.press("Space");
    await expect(commandsKey).toBeChecked();
    await closeDialog();
    await page.keyboard.press("Control+3");
    await expect(commands).toHaveCount(0);

    await openSettings();
    await expect(commandsKey).not.toBeChecked();
    const review = settings.getByRole("textbox", {
      name: "レビュー",
      exact: true,
    });
    const findPrimary = settings.getByRole("textbox", {
      name: "作業ツリー内を検索",
      exact: true,
    });
    await findPrimary.press("Control+Alt+y");
    await review.press("Control+Shift+F");
    await expect(review).toHaveValue("Ctrl+Shift+F");
    await expect(findKey).toBeDisabled();
    await expect(findKey).toHaveAccessibleDescription(/レビューに割り当て済み/);
    await commandsKey.check();
    await searchKey.check();
    const savedBefore = await page.evaluate(() =>
      localStorage.getItem("bindings"),
    );
    await page.evaluate(() =>
      document.documentElement.setAttribute("data-deny-shortcut-save", ""),
    );
    await addShortcuts.click();
    await expect(presets.getByRole("alert")).toContainText(
      "ショートカットを保存できませんでした",
    );
    await expect(commandsKey).toBeChecked();
    await expect(searchKey).toBeChecked();
    await expect(addShortcuts).toBeEnabled();
    assert.equal(
      await page.evaluate(() => localStorage.getItem("bindings")),
      savedBefore,
    );
    await expect(presets.getByRole("button", { name: /を解除/ })).toHaveCount(
      0,
    );
    await page.evaluate(() =>
      document.documentElement.removeAttribute("data-deny-shortcut-save"),
    );
    await addShortcuts.click();
    await expect(presets.getByRole("button", { name: /を解除/ })).toHaveCount(
      2,
    );
    await expect(presets.getByRole("alert")).toHaveCount(0);
    await review.press("Control+3");
    await expect(review).toHaveValue("Ctrl+Shift+F");
    await expect(
      settings.getByText(/すでに割り当て済み.*コマンドパレット/),
    ).toBeVisible();
    await settings.getByText(/すでに割り当て済み.*コマンドパレット/).click();
    await page.keyboard.press("Control+3");
    await expect(settings).toBeVisible();
    await expect(commands).toHaveCount(0);
    const screenshots = process.env.GROVE_KEY_PRESET_SCREENSHOTS;
    if (screenshots) {
      await presets
        .getByText("他の IDE のショートカット", { exact: true })
        .scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "key-presets-ja.png") });
    }
    await closeDialog();

    for (const key of ["Control+3", "Control+Shift+P"]) {
      await page.keyboard.press(key);
      await expect(commands).toBeVisible();
      await closeDialog();
    }
    await page.keyboard.press("Control+t");
    await expect(search).toBeVisible();
    await closeDialog();

    await openSettings();
    await review.press("Control+Alt+d");
    await expect(findKey).toBeEnabled();
    await findKey.check();
    await addShortcuts.click();
    await closeDialog();
    await page.reload();
    await page.getByTestId("prompt").waitFor();
    await page.keyboard.press("Control+3");
    await commands.getByTestId("search").fill("作業ツリー内を検索");
    const findCommand = commands.getByRole("option", {
      name: /作業ツリー内を検索/u,
    });
    await expect(findCommand).toContainText("Ctrl+Alt+Y");
    await expect(findCommand).toContainText("Ctrl+Shift+F");
    if (screenshots)
      await page.screenshot({ path: join(screenshots, "command-keys.png") });
    await closeDialog();
    await page.keyboard.press("Control+k");
    await search.getByTestId("search").fill("source.txt");
    await search.getByRole("option", { name: /source\.txt/ }).click();
    const editor = page.locator('.gc-file-host[aria-busy="false"]');
    const line = editor
      .locator(".view-line")
      .getByText("shortcut search fixture", { exact: true });
    await line.click();
    const editorInput = editor.locator(":focus");
    await editorInput.dispatchEvent("compositionstart", { bubbles: true });
    await page.keyboard.press("Control+3");
    await expect(commands).toHaveCount(0);
    await editorInput.dispatchEvent("compositionend", { bubbles: true });
    await page.keyboard.press("Control+f");
    const findInput = editor.locator(".find-widget :focus");
    await expect(findInput).toBeVisible();
    await page.keyboard.press("Control+3");
    await expect(commands).toHaveCount(0);
    await findInput.press("Escape");

    await line.click();
    await page.keyboard.press("Control+3");
    await expect(commands).toBeVisible();
    await page.keyboard.press("Control+t");
    await expect(commands).toBeVisible();
    await expect(search).toHaveCount(0);
    await closeDialog();
    await line.click();
    await page.keyboard.press("Control+t");
    await expect(search).toBeVisible();
    await closeDialog();
    await line.click();
    await page.keyboard.press("Control+Shift+F");
    await worktree
      .getByRole("combobox", { name: "本文を検索" })
      .fill("shortcut search fixture");
    await worktree.getByRole("button", { name: "検索", exact: true }).click();
    await expect(
      worktree.getByText("source.txt", { exact: true }).first(),
    ).toBeVisible();
    await closeDialog();

    await page.keyboard.press("Control+Alt+y");
    await expect(worktree).toBeVisible();
    await closeDialog();

    await page.setViewportSize({ width: 420, height: 660 });
    await openSettings();
    await Promise.all([
      page.waitForEvent("load"),
      settings
        .getByRole("combobox", { name: "言語 / Language" })
        .selectOption("en"),
    ]);
    await page.getByTestId("prompt").waitFor();
    await openSettings();
    const english = page.getByRole("dialog", { name: "Settings", exact: true });
    const englishPresets = english.getByRole("group", {
      name: "Shortcuts from other IDEs",
      exact: true,
    });
    const removeCommand = englishPresets.getByRole("button", {
      name: "Remove Command palette Ctrl+3",
      exact: true,
    });
    await expect(removeCommand).toBeVisible();
    assert(
      await english
        .locator(".dialog")
        .evaluate((panel) => panel.scrollWidth === panel.clientWidth),
    );
    await englishPresets.evaluate((group) =>
      group.scrollIntoView({ block: "center" }),
    );
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, "key-presets-en-narrow.png"),
      });
    await removeCommand.click();
    await expect(removeCommand).toHaveCount(0);
    await expect(
      englishPresets.getByRole("button", { name: /Remove .* Ctrl\+/ }),
    ).toHaveCount(2);
    await closeDialog();
    await page.reload();
    await page.getByTestId("prompt").waitFor();
    await page.keyboard.press("Control+3");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.keyboard.press("Control+Shift+P");
    await expect(
      page.getByRole("dialog", { name: "Command palette", exact: true }),
    ).toBeVisible();
    await closeDialog();
    await page.keyboard.press("Control+t");
    await expect(
      page.getByRole("dialog", { name: "Search everywhere", exact: true }),
    ).toBeVisible();
    await closeDialog();
    await page.setViewportSize({ width: 1000, height: 720 });
    await page.keyboard.press("Control+Backquote");
    const terminal = page.getByRole("textbox", { name: "Terminal input" });
    await terminal.focus();
    await terminal.press("Control+t");
    await expect.poll(() => terminalInputs).toContain("\x14");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
