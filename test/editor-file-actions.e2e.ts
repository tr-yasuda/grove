import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-file-actions-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "repo");
const service = new Service(join(scratch, "profile.sqlite"), () => {});
const browser = await launchChromium();
const file = "orders.ts";
const source = "const order = { id: 1 };\n";
const otherFile = "summary.json";
const legacyFile = "legacy.txt";
const utf16File = "legacy-utf16.txt";
const otherSource = '{"summary": true}\n';
const errors: string[] = [];
const screenshots = process.env.GROVE_FILE_ACTION_SCREENSHOTS;

async function openFile(page: Page, sessionId: string, locale: "ja" | "en") {
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    (operation: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, operation), operation);
      const method: unknown = Reflect.get(service.api, operation);
      assert(typeof method === "function", operation);
      return Reflect.apply(method, service.api, args);
    },
  );
  await page.addInitScript(
    ({ sessionId, path, locale }) => {
      if (window !== window.top) return;
      localStorage.setItem("grove.locale", locale);
      localStorage.setItem("current", JSON.stringify(sessionId));
      localStorage.setItem("selected", JSON.stringify(path));
      localStorage.setItem("editing", "true");
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { sessionId, path: file, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
}

async function assertWithin(control: Locator, frame: Locator) {
  const bounds = await control.boundingBox();
  const container = await frame.boundingBox();
  assert(bounds && container);
  assert(
    bounds.x >= container.x &&
      bounds.x + bounds.width <= container.x + container.width &&
      bounds.y >= container.y &&
      bounds.y + bounds.height <= container.y + container.height,
    `${await control.textContent()} が操作帯の端で隠れています。操作 ${JSON.stringify(bounds)}、操作帯 ${JSON.stringify(container)}`,
  );
}

async function assertFocused(control: Locator) {
  assert(
    await control.evaluate((element) => document.activeElement === element),
  );
}

try {
  await mkdir(repo);
  await writeFile(join(repo, file), source);
  await writeFile(join(repo, otherFile), otherSource);
  await writeFile(join(repo, legacyFile), Buffer.from([0x93, 0xfa, 0x0a]));
  await writeFile(
    join(repo, utf16File),
    Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("原稿\n", "utf16le"),
    ]),
  );
  await writeFile(join(repo, "Sample.java"), "class Sample {}\n");
  await writeFile(
    join(repo, "example.fxml"),
    "<?import javafx.scene.layout.VBox?><VBox/>\n",
  );
  await writeFile(
    join(repo, "example.http"),
    "GET https://example.test/items\n",
  );
  await writeFile(join(repo, "checks.css"), "body { color: green; }\n");
  await writeFile(join(repo, "Checks.kt"), "fun checks() = true\n");
  await writeFile(join(repo, "preview.md"), "# Preview fixture\n");
  await writeFile(join(repo, "preview.sql"), "SELECT 7 AS total;\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repo, "ファイルの操作を探す");
  const japanese = await browser.newPage({
    viewport: { width: 860, height: 640 },
  });
  await openFile(japanese, session.id, "ja");
  const toolbar = japanese.locator(".gc-bar");
  const editor = japanese.locator('.gc-file-host[aria-busy="false"]');
  const toggle = japanese.getByRole("button", {
    name: "このファイルの操作",
    exact: true,
  });
  const save = japanese.getByRole("button", { name: "保存", exact: true });
  const search = japanese.getByRole("searchbox", {
    name: "ファイルの操作を検索",
  });
  const codePattern = japanese.getByRole("button", {
    name: "構文検索",
    exact: true,
  });
  const bookmark = japanese.getByRole("button", {
    name: "現在行をブックマーク",
    exact: true,
  });
  await editor.locator(".view-line").first().click();
  await japanese.keyboard.press("End");
  await japanese.keyboard.insertText(" // draft");
  const modified = toolbar.getByText(/^未保存/);
  await modified.waitFor();
  await assertWithin(modified, toolbar);
  await assertWithin(save, toolbar);
  await assertWithin(toggle, toolbar);
  const directControl = await codePattern.elementHandle();
  const height = await editor.evaluate((host) => host.clientHeight);
  if (screenshots) await japanese.screenshot({ path: `${screenshots}-ja.png` });

  const strip = toolbar.locator(".gc-file-action-groups");
  await assertWithin(codePattern.locator("svg"), strip);
  await bookmark.focus();
  await assertFocused(bookmark);
  await assertWithin(bookmark, strip);
  await assertWithin(save, toolbar);
  await toggle.press("Enter");
  await assertFocused(search);
  await japanese
    .getByRole("heading", { name: "検索と移動", exact: true })
    .waitFor();
  await japanese.getByRole("heading", { name: "編集", exact: true }).waitFor();
  await bookmark.waitFor();
  if (screenshots)
    await japanese.screenshot({ path: `${screenshots}-ja-open.png` });
  const encoding = japanese.getByRole("combobox", { name: "文字コード" });
  for (const name of [
    "Shift_JIS (Windows-31J)",
    "UTF-16（BOM 付き）",
    "Windows-31J",
    "BOM",
  ]) {
    await search.fill(name);
    await encoding.waitFor();
  }
  await search.fill("TypeScript の名前を変更");
  await japanese
    .getByRole("button", { name: "TypeScript の名前を変更", exact: true })
    .waitFor();
  await search.fill("Ｃｏｄｅ Pattern");
  await bookmark.waitFor({ state: "hidden" });
  await codePattern.waitFor();
  assert.equal(await codePattern.count(), 1);
  assert(
    await codePattern.evaluate(
      (current, direct) => current === direct,
      directControl,
    ),
  );
  await japanese.keyboard.press("Tab");
  await assertFocused(codePattern);
  await japanese.keyboard.press("Shift+Tab");
  await assertFocused(search);

  await japanese.setViewportSize({ width: 680, height: 570 });
  assert.equal(await search.inputValue(), "Ｃｏｄｅ Pattern");
  await assertFocused(search);
  await assertWithin(save, toolbar);
  await assertWithin(toggle, toolbar);
  await assertWithin(modified, toolbar);
  await search.fill("見つからない操作");
  await toolbar
    .getByRole("status")
    .getByText("一致する操作がありません。")
    .waitFor();
  assert.equal(await toolbar.getByRole("heading").count(), 0);

  await search.fill("");
  const ime = await japanese.context().newCDPSession(japanese);
  await ime.send("Input.imeSetComposition", {
    text: "こうぶん",
    selectionStart: 4,
    selectionEnd: 4,
  });
  await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await ime.send("Input.insertText", { text: "構文" });
  await codePattern.waitFor();
  await search.press("Escape");
  await search.waitFor({ state: "hidden" });
  await assertFocused(toggle);
  await japanese.setViewportSize({ width: 860, height: 640 });
  assert.equal(await editor.evaluate((host) => host.clientHeight), height);

  await toggle.click();
  assert.equal(await search.inputValue(), "");
  await search.fill("Copyright");
  const notice = japanese.getByRole("button", {
    name: "著作権通知",
    exact: true,
  });
  await notice.click();
  const dialog = japanese.getByRole("dialog", {
    name: "著作権通知",
    exact: true,
  });
  await dialog.waitFor();
  await japanese.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await assertFocused(notice);
  assert.equal(await search.inputValue(), "Copyright");
  await search.fill("構文検索");
  await codePattern.click();
  const pattern = japanese.getByRole("region", {
    name: "構文検索",
    exact: true,
  });
  await pattern.getByRole("textbox", { name: "コード例" }).waitFor();
  await save.click();
  await japanese.getByText("保存済み", { exact: true }).waitFor();
  assert.equal(
    await readFile(join(session.cwd, file), "utf8"),
    "const order = { id: 1 }; // draft\n",
  );

  await japanese.getByRole("button", { name: "ファイル", exact: true }).click();
  await japanese.getByTitle(otherFile, { exact: true }).click();
  await editor.getByText("summary", { exact: false }).waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await toggle.click();
  assert.equal(await search.inputValue(), "");
  assert.equal(await codePattern.count(), 0);
  await japanese
    .getByRole("button", { name: "JSONPath", exact: true })
    .waitFor();
  assert.equal(
    await readFile(join(session.cwd, otherFile), "utf8"),
    otherSource,
  );
  await japanese.close();

  const english = await browser.newPage({
    viewport: { width: 860, height: 640 },
  });
  await openFile(english, session.id, "en");
  await english.getByText("Saved", { exact: true }).waitFor();
  if (screenshots) await english.screenshot({ path: `${screenshots}-en.png` });
  const englishToggle = english.getByRole("button", {
    name: "Actions for this file",
    exact: true,
  });
  const outline = english.getByRole("button", {
    name: "File structure",
    exact: true,
  });
  const englishPattern = english.getByRole("button", {
    name: "Code pattern search",
    exact: true,
  });
  const selectionHistory = english.getByRole("button", {
    name: "Git history for selection",
    exact: true,
  });
  const englishBookmark = english.getByRole("button", {
    name: "Bookmark current line",
    exact: true,
  });
  const englishStrip = english.locator(".gc-file-action-groups");
  await english
    .locator('.gc-file-host[aria-busy="false"] .view-line')
    .first()
    .click();
  await english.keyboard.press("End");
  await english.keyboard.insertText(" // review");
  const englishStatus = english.getByText("Modified · backed up", {
    exact: true,
  });
  await englishStatus.waitFor();
  for (const viewport of [
    { width: 1020, height: 660 },
    { width: 500, height: 430 },
    { width: 420, height: 360 },
  ]) {
    await english.setViewportSize(viewport);
    assert(
      await englishStatus.evaluate((status) => {
        const text = document.createRange();
        text.selectNodeContents(status);
        return text.getClientRects().length <= 2;
      }),
      `${viewport.width}px の画面で保存状態が細かく折り返されています`,
    );
    await englishToggle.focus();
    await english.keyboard.press("Tab");
    await assertFocused(outline);
    await assertWithin(outline, englishStrip);
    assert(
      (await outline
        .getByText("File structure", { exact: true })
        .boundingBox())!.width > 20,
    );
    await english.keyboard.press("Tab");
    await english.keyboard.press("Tab");
    await assertFocused(englishPattern);
    await assertWithin(englishPattern, englishStrip);
    assert(
      (await englishPattern
        .getByText("Code pattern search", { exact: true })
        .boundingBox())!.width > 20,
    );
    await english.keyboard.press("Tab");
    await english.keyboard.press("Tab");
    await assertFocused(selectionHistory);
    await assertWithin(selectionHistory, englishStrip);
    if (screenshots && viewport.width === 420)
      await english.screenshot({ path: `${screenshots}-selection.png` });
    await english.keyboard.press("Tab");
    await assertFocused(englishBookmark);
    await assertWithin(englishBookmark, englishStrip);
    if (viewport.width === 1020) {
      await english.setViewportSize({ width: 800, height: 660 });
      await english.waitForFunction(
        ({ action, strip }) => {
          const bounds = action.getBoundingClientRect();
          const area = strip.getBoundingClientRect();
          return bounds.left >= area.left && bounds.right <= area.right;
        },
        {
          action: await englishBookmark.elementHandle(),
          strip: await englishStrip.elementHandle(),
        },
      );
      await assertFocused(englishBookmark);
    }
  }
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-en-small.png` });
  await english.setViewportSize({ width: 860, height: 640 });
  await englishToggle.click();
  await english.getByRole("heading", { name: "Find and navigate" }).waitFor();
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-en-open.png` });
  const englishSearch = english.getByRole("searchbox", {
    name: "Search file actions",
  });
  await englishSearch.fill("UTF-16 (with BOM)");
  await english.getByRole("combobox", { name: "Encoding" }).waitFor();
  await englishSearch.fill("Rename TypeScript symbol");
  await english
    .getByRole("button", { name: "Rename TypeScript symbol", exact: true })
    .waitFor();
  await englishSearch.fill("構文検索");
  await englishPattern.waitFor();
  await english
    .getByRole("button", { name: "Bookmark current line", exact: true })
    .waitFor({ state: "hidden" });
  await englishPattern.press("Enter");
  await english
    .getByRole("region", { name: "Code pattern search" })
    .getByRole("textbox", { name: "Code example" })
    .waitFor();
  await english.getByRole("button", { name: "Save", exact: true }).click();
  await english.getByText("Saved", { exact: true }).waitFor();
  await english.getByRole("button", { name: "Files", exact: true }).click();
  await english.getByTitle(legacyFile, { exact: true }).click();
  await english
    .getByRole("button", { name: "Shift_JIS (Windows-31J)", exact: true })
    .click();
  await english.getByText("Read only", { exact: true }).waitFor();
  await englishToggle.click();
  const reopenUtf8 = english.getByRole("button", {
    name: "Open as UTF-8",
    exact: true,
  });
  for (const name of ["Shift_JIS (Windows-31J)", "Windows-31J"]) {
    await englishSearch.fill(name);
    await reopenUtf8.waitFor();
  }
  await englishSearch.fill("Multiple cursors");
  await english.getByText("No matching actions.", { exact: true }).waitFor();
  assert.equal(
    await english.getByRole("heading", { name: "Edit", exact: true }).count(),
    0,
  );
  await english.getByTitle(utf16File, { exact: true }).click();
  await english
    .getByRole("button", { name: "UTF-16 (with BOM)", exact: true })
    .click();
  await english.getByText("Read only", { exact: true }).waitFor();
  await englishToggle.click();
  for (const name of ["UTF-16 (with BOM)", "UTF-16（BOM 付き）", "BOM"]) {
    await englishSearch.fill(name);
    await reopenUtf8.waitFor();
  }
  for (const { path, name, closeOnEscape } of [
    { path: "Sample.java", name: "Code pattern search" },
    { path: "Sample.java", name: "JPA declarations", closeOnEscape: true },
    { path: "example.fxml", name: "FXML references" },
    { path: "example.http", name: "HTTP request" },
    { path: otherFile, name: "OpenAPI operations" },
  ]) {
    await english.getByTitle(path, { exact: true }).click();
    await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
    if (!(await englishSearch.isVisible())) await englishToggle.click();
    await englishSearch.fill(name);
    const action = english.getByRole("button", { name, exact: true });
    await action.press("Enter");
    const panel = english.getByRole("region", { name, exact: true });
    await panel.waitFor();
    await englishSearch.fill("Language server");
    await action.waitFor({ state: "hidden" });
    if (closeOnEscape) await panel.press("Escape");
    else
      await panel
        .getByRole("button", { name: "Close", exact: true })
        .press("Enter");
    await panel.waitFor({ state: "hidden" });
    await assertFocused(englishSearch);
  }
  for (const { path, stop, start } of [
    {
      path: "checks.css",
      stop: "Stop Stylelint",
      start: "Check with Stylelint",
    },
    {
      path: "Checks.kt",
      stop: "Stop Kotlin check",
      start: "Check with Kotlin",
    },
  ]) {
    await english.getByTitle(path, { exact: true }).click();
    await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await englishToggle.click();
    await englishSearch.fill(stop);
    await english.getByText("No matching actions.", { exact: true }).waitFor();
    await englishSearch.fill(start);
    await english.getByRole("button", { name: start, exact: true }).waitFor();
  }

  await english.getByTitle("preview.md", { exact: true }).click();
  await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
  await englishToggle.click();
  const closePreview = english
    .locator(".gc-bar")
    .getByRole("button", { name: "Close", exact: true });
  const openMarkdown = english.getByRole("button", {
    name: "Preview",
    exact: true,
  });
  await englishSearch.fill("プレビュー");
  await openMarkdown.press("Enter");
  const markdown = english
    .locator(".document-preview")
    .getByRole("heading", { name: "Preview fixture", exact: true });
  await markdown.waitFor();
  await assertFocused(closePreview);
  await english.keyboard.press("Enter");
  await markdown.waitFor({ state: "hidden" });
  await assertFocused(openMarkdown);
  assert.equal(await englishSearch.inputValue(), "プレビュー");

  await english.getByTitle("preview.sql", { exact: true }).click();
  await english.locator('.gc-file-host[aria-busy="false"]').waitFor();
  await englishToggle.click();
  await englishSearch.fill("Run in memory");
  const runInMemory = english.getByRole("button", {
    name: "Run in memory",
    exact: true,
  });
  await runInMemory.press("Enter");
  const sqlResult = english
    .locator(".document-preview")
    .getByRole("cell", { name: "7", exact: true });
  await sqlResult.waitFor();
  await assertFocused(closePreview);
  await english.keyboard.press("Enter");
  await sqlResult.waitFor({ state: "hidden" });
  await assertFocused(runInMemory);

  await englishSearch.fill("Try migration");
  const tryMigration = english.getByRole("button", {
    name: "Try migration",
    exact: true,
  });
  await tryMigration.press("Enter");
  const migration = english.getByRole("region", {
    name: "Try a SQLite migration",
    exact: true,
  });
  await assertFocused(migration.getByRole("combobox", { name: "Snapshot" }));
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-migration.png` });
  await closePreview.press("Enter");
  await migration.waitFor({ state: "hidden" });
  await assertFocused(tryMigration);
  assert.equal(await englishSearch.inputValue(), "Try migration");

  await tryMigration.press("Enter");
  await migration.waitFor();
  await englishSearch.fill("Close");
  await closePreview.press("Enter");
  await migration.waitFor({ state: "hidden" });
  await english.getByText("No matching actions.", { exact: true }).waitFor();
  await assertFocused(englishSearch);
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
