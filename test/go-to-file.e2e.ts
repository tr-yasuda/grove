import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator, Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-go-to-file-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const workbench = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const repo = join(scratch, "repo");
const path = "src/請求 明細.txt";
const invoiceDirectory =
  "applications/customer-billing/src/main/resources/templates/invoice";
const source = "Selected worktree file";
const otherSource = "Same path in another worktree";
const errors: string[] = [];
const screenshots = process.env.GROVE_GO_TO_FILE_SCREENSHOTS;

async function openPage(
  locale: "ja" | "en",
  sessionId: string,
  beforeInvoke?: (operation: string) => Promise<void>,
  api = workbench.api,
) {
  const page = await browser.newPage({ viewport: { width: 860, height: 640 } });
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    async (operation: string, ...args: unknown[]) => {
      if (beforeInvoke) await beforeInvoke(operation);
      assert(Object.hasOwn(api, operation), operation);
      const method: unknown = Reflect.get(api, operation);
      assert(typeof method === "function", operation);
      return Reflect.apply(method, api, args);
    },
  );
  await page.addInitScript(
    ({ locale, sessionId }) => {
      if (window !== window.top) return;
      localStorage.setItem("grove.locale", locale);
      localStorage.setItem("current", JSON.stringify(sessionId));
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { locale, sessionId },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  return page;
}

async function fromCommands(page: Page, paletteName: string, command: string) {
  await page.keyboard.press("Control+Shift+p");
  const commands = page.getByRole("combobox", { name: paletteName });
  await commands.fill(command);
  await page
    .getByRole("option", { selected: true })
    .getByText(command, { exact: true })
    .waitFor();
  await commands.press("Enter");
  return page.getByRole("combobox", { name: command });
}

function fileResults(page: Page, name: string) {
  return page
    .getByRole("listbox", { name })
    .and(page.locator('[aria-busy="false"]'));
}

async function assertFocused(element: Locator) {
  assert.equal(
    await element.evaluate((node) => document.activeElement === node),
    true,
  );
}

test("選んだ作業ツリーのファイルを名前やパスで探して開く", async () => {
  try {
    await mkdir(join(repo, "src"), { recursive: true });
    await writeFile(join(repo, path), source + "\n");
    for (const region of ["asia", "europe"]) {
      const directory = join(repo, invoiceDirectory, region);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "invoice.txt"), region + " invoice\n");
    }

    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await workbench.api.create(repo, "請求の見直し");
    const other = await workbench.api.create(repo, "別の作業ツリー");
    await writeFile(
      join(session.cwd, "src/first-only.txt"),
      "First worktree only\n",
    );
    await writeFile(
      join(other.cwd, "src/second-only.txt"),
      "Second worktree only\n",
    );
    await writeFile(join(other.cwd, path), otherSource + "\n");

    const inspection = deferred<void>();
    let inspectCalls = 0;
    const delayed = await openPage("en", session.id, async (operation) => {
      if (operation !== "inspect" || ++inspectCalls !== 1) return;
      await inspection.promise;
      throw Error("Inspection unavailable");
    });
    await delayed.locator("footer").filter({ hasText: session.cwd }).waitFor();
    const delayedSearch = await fromCommands(
      delayed,
      "Command palette",
      "Go to File",
    );
    await delayedSearch.fill("請求");
    await delayed.getByText("Searching…", { exact: true }).waitFor();
    assert.equal(
      await delayed.getByText("No matches", { exact: true }).count(),
      0,
    );
    inspection.resolve();
    await delayed
      .getByRole("alert")
      .filter({ hasText: /Could not load the worktree file list/ })
      .waitFor();
    assert.equal(
      await delayed
        .getByRole("listbox", { name: "Results" })
        .getByRole("option")
        .count(),
      0,
    );
    await delayedSearch.press("Escape");
    await delayedSearch.waitFor({ state: "hidden" });
    await delayed.keyboard.press("Control+Alt+r");
    await fromCommands(delayed, "Command palette", "Go to File");
    await delayedSearch.fill("請求");
    await fileResults(delayed, "Results")
      .getByRole("option", { name: /src\/請求 明細\.txt/ })
      .waitFor();
    await delayed.close();

    const japanese = await openPage("ja", session.id);
    await japanese.locator("footer").filter({ hasText: session.cwd }).waitFor();
    const prompt = japanese.getByTestId("prompt");
    await prompt.fill("操作前の下書き");
    const search = await fromCommands(
      japanese,
      "コマンドパレット",
      "ファイルを探して開く",
    );
    const matches = fileResults(japanese, "検索結果");
    await assertFocused(search);
    await search.fill("only");
    await matches
      .getByRole("option", { name: /src\/first-only\.txt/ })
      .waitFor();
    assert.equal(await matches.getByRole("option").count(), 1);
    await search.press("Escape");
    await search.waitFor({ state: "hidden" });
    await assertFocused(prompt);
    assert.equal(await prompt.inputValue(), "操作前の下書き");

    await fromCommands(japanese, "コマンドパレット", "ファイルを探して開く");
    const ime = await japanese.context().newCDPSession(japanese);
    await ime.send("Input.imeSetComposition", {
      text: "せいきゅう",
      selectionStart: 5,
      selectionEnd: 5,
    });
    await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
    assert.equal(await search.isVisible(), true);
    await ime.send("Input.insertText", { text: "請求" });
    assert.equal(await search.inputValue(), "請求");
    await matches
      .getByRole("option", { name: /src\/請求 明細\.txt/ })
      .waitFor();
    if (screenshots)
      await japanese.screenshot({ path: screenshots + "-ja.png" });
    await search.press("Enter");
    await search.waitFor({ state: "hidden" });
    const editorBody = japanese.locator(".gc-file-host .view-line");
    await editorBody.getByText(source, { exact: true }).waitFor();
    await japanese
      .locator(".gc-file-host :focus")
      .waitFor({ state: "attached" });
    await japanese.keyboard.press("End");
    await japanese.keyboard.insertText(" draft");
    const draft = editorBody.getByText(source + " draft", { exact: true });
    await draft.waitFor();
    await fromCommands(japanese, "コマンドパレット", "ファイルを探して開く");
    await search.fill("first-only");
    await matches.getByRole("option", { name: /first-only/ }).waitFor();
    const confirmation = japanese
      .waitForEvent("dialog")
      .then(async (dialog) => {
        await dialog.dismiss();
        assert.match(dialog.message(), /未保存の変更があります/);
      });
    await search.press("Enter");
    await confirmation;
    await assertFocused(search);
    await search.press("Escape");
    await assertFocused(japanese.locator(".gc-file-host :focus"));
    await draft.waitFor();
    await japanese.keyboard.press("Control+z");
    await editorBody.getByText(source, { exact: true }).waitFor();
    await japanese.keyboard.press("Control+Tab");
    await japanese.locator("footer").filter({ hasText: other.cwd }).waitFor();
    await fromCommands(japanese, "コマンドパレット", "ファイルを探して開く");
    await search.fill("only");
    await matches
      .getByRole("option", { name: /src\/second-only\.txt/ })
      .waitFor();
    assert.equal(await matches.getByRole("option").count(), 1);
    await search.fill("src/請求");
    await matches.getByRole("option", { name: /src\/請求 明細\.txt/ }).click();
    await editorBody.getByText(otherSource, { exact: true }).waitFor();

    const english = await openPage("en", session.id);
    await english.locator("footer").filter({ hasText: session.cwd }).waitFor();
    await english.keyboard.press("Control+Alt+k");
    const settings = english.getByRole("dialog", { name: "Settings" });
    const binding = settings.getByRole("textbox", {
      name: "Go to File",
      exact: true,
    });
    assert.equal(await binding.inputValue(), "");
    await binding.press("Control+Alt+g");
    assert.equal(await binding.inputValue(), "Ctrl+Alt+G");
    await binding.press("Escape");
    await settings.waitFor({ state: "hidden" });

    await english.setViewportSize({ width: 450, height: 440 });
    await english.keyboard.press("Control+Alt+g");
    const englishSearch = english.getByRole("combobox", { name: "Go to File" });
    await assertFocused(englishSearch);
    await englishSearch.fill("invoice.txt");
    const englishMatches = fileResults(english, "Results");
    for (const region of ["asia", "europe"]) {
      const candidate = invoiceDirectory + "/" + region + "/invoice.txt";
      await englishMatches
        .getByRole("option", { name: candidate, selected: true })
        .waitFor();
      assert.equal(await englishMatches.getByRole("option").count(), 2);
      await assertFocused(englishSearch);
      const visiblePath = english
        .locator(".palette > p")
        .filter({ hasText: candidate });
      await visiblePath.waitFor();
      assert(
        await visiblePath.evaluate((path) => {
          const bounds = path.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(path);
          const lines = Array.from(text.getClientRects());
          return (
            lines.length > 1 &&
            lines.every(
              (line) =>
                line.x >= bounds.x &&
                line.right <= bounds.right &&
                line.bottom <= window.innerHeight,
            )
          );
        }),
        candidate,
      );
      if (region === "asia") await englishSearch.press("ArrowDown");
    }
    if (screenshots)
      await english.screenshot({ path: screenshots + "-en-narrow.png" });
    await englishSearch.press("Escape");
    await englishSearch.waitFor({ state: "hidden" });

    await fromCommands(english, "Command palette", "Go to File");
    await englishSearch.fill("first-only");
    await fileResults(english, "Results")
      .getByRole("option", { name: /first-only/ })
      .waitFor();
    await englishSearch.press("Escape");
    await english.getByTestId("prompt").focus();
    await english.keyboard.press("Control+k");
    const everywhere = english.getByRole("combobox", {
      name: "Search everywhere",
    });
    await everywhere.waitFor();
    await english.getByRole("button", { name: "Find in worktree" }).waitFor();
    const emptyWorkbench = new Service(join(scratch, "empty.sqlite"), () => {});
    try {
      const empty = await openPage("en", "", undefined, emptyWorkbench.api);
      const newSession = empty.getByRole("dialog", { name: "New session" });
      await newSession.waitFor();
      await empty.keyboard.press("Escape");
      await newSession.waitFor({ state: "hidden" });
      await empty.keyboard.press("Control+Shift+p");
      const commands = empty.getByRole("combobox", { name: "Command palette" });
      await commands.fill("Go to File");
      await commands.press("Enter");
      const withoutSession = empty.getByRole("dialog", { name: "Go to File" });
      await withoutSession
        .getByText("Open a session to find files in its worktree.")
        .waitFor();
      await withoutSession.getByRole("button", { name: "New session" }).click();
      await newSession.waitFor();
      await empty.close();
    } finally {
      await emptyWorkbench.shutdown();
      emptyWorkbench.store.db.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await workbench.shutdown();
    workbench.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
