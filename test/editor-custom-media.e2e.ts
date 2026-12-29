import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Browser, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test("未保存のカスタムメディア宣言と同名の候補へ移動して編集を続ける", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-custom-media-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const path = "breakpoints.css";
  const saved =
    "/* Breakpoints */\n@media (--breakpoint) { p { color: green } }\n@media (color) {}\n";
  const declaration = "@custom-media --breakpoint (width > 40em);";
  const postcss = "theme.postcss";
  const pcss = "standalone.pcss";
  const theme = [
    "/*💚*/ @custom-media --breakpoint (width >= 25em);",
    "@layer base {",
    "  @custom-media --breakpoint false;",
    "}",
    "@media not (--breakpoint) { .pane {",
  ].join("\r\n");
  let browser: Browser | undefined;

  try {
    await mkdir(repository);
    await writeFile(join(repository, path), saved);
    await writeFile(join(repository, postcss), theme);
    await writeFile(join(repository, pcss), "@media (--breakpoint) { }\n");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "ブレークポイントの画面");
    const session = await service.api.create(repository, "CSS の編集");
    const chromium = await launchChromium();
    browser = chromium;
    const errors: string[] = [];
    async function openPage(path: string, locale: "ja" | "en", width: number) {
      const page = await chromium.newPage({ viewport: { width, height: 820 } });
      page.setDefaultTimeout(4_000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.exposeFunction(
        "invoke",
        (method: string, ...args: unknown[]) =>
          dispatchDesktopRequest(
            {
              ...service.api,
              choose: async () => undefined,
              flushDraftStorage: () => {},
              reloadRenderer: async () => {},
              setDialogLanguage: () => {},
              pluginCatalog: async () => "",
              terminal: async () => {},
              input: () => {},
              terminalDrained: () => {},
            },
            method,
            args,
          ),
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
      return page;
    }
    function editorAt(page: Page) {
      return page.locator('.gc-file-host[aria-busy="false"]');
    }
    const screenshots = process.env.GROVE_CUSTOM_MEDIA_SCREENSHOTS;
    const page = await openPage(path, "ja", 1320);
    const editor = editorAt(page);
    const lines = editor.locator(".view-line");
    const usage = lines.filter({ hasText: "@media (--breakpoint)" });
    const modifier = process.platform === "darwin" ? "Meta" : "Control";

    await usage.click();
    await page.keyboard.press(`${modifier}+Home`);
    await page.keyboard.insertText(`${declaration}\n`);
    await lines.filter({ hasText: declaration }).waitFor();
    async function selectUsage() {
      await usage.click();
      await page.keyboard.press("Home");
      for (let step = 0; step < 10; step++)
        await page.keyboard.press("ArrowRight");
    }
    await selectUsage();

    await page.getByRole("button", { name: "このファイルの操作" }).click();
    await page
      .getByRole("searchbox", { name: "ファイルの操作を検索" })
      .fill("カスタムメディア");
    const action = page.getByRole("button", {
      name: "カスタムメディアの宣言を探す",
    });
    await action.click();
    await editor.locator(".monaco-editor.focused").waitFor();
    await page.keyboard.insertText("/*移動先*/");
    await lines
      .filter({
        hasText: "@custom-media /*移動先*/--breakpoint (width > 40em);",
      })
      .waitFor();
    assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);

    await page.keyboard.press(`${modifier}+z`);
    await page.keyboard.press(`${modifier}+Home`);
    await page.keyboard.insertText(
      "@custom-media --breakpoint (width > 60em);\n",
    );
    await selectUsage();
    await action.click();
    const candidates = page.getByRole("region", {
      name: "カスタムメディアの宣言を探す",
    });
    const first = candidates.getByRole("button", { name: /1:15.*60em/ });
    await first.waitFor();
    await candidates.getByRole("heading", { name: "宣言候補" }).waitFor();
    if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
    await usage.click();
    await page.keyboard.press(`${modifier}+Home`);
    await page.keyboard.insertText("/* 追加した行 */\n");
    await candidates.waitFor({ state: "hidden" });
    await selectUsage();
    await action.click();
    const second = candidates.getByRole("button", { name: /3:15.*40em/ });
    await second.press("Enter");
    await editor.locator(".monaco-editor.focused").waitFor();
    await page.keyboard.insertText("/*3行目*/");
    await lines
      .filter({
        hasText: "@custom-media /*3行目*/--breakpoint (width > 40em);",
      })
      .waitFor();
    assert.equal(await readFile(join(session.cwd, path), "utf8"), saved);
    const english = await openPage(postcss, "en", 600);
    const englishEditor = editorAt(english);
    const englishLines = englishEditor.locator(".view-line");
    const englishAction = english.getByRole("button", {
      name: "Find custom media declarations",
    });
    const englishResults = english.getByRole("region", {
      name: "Find custom media declarations",
    });
    const actionSearch = english.getByRole("searchbox", {
      name: "Search file actions",
    });
    async function findDeclarationsOnLine(line: string, offset: number) {
      await englishLines.filter({ hasText: line }).click();
      await english.keyboard.press("Home");
      for (let step = 0; step < offset; step++)
        await english.keyboard.press("ArrowRight");
      if (!(await actionSearch.isVisible()))
        await english
          .getByRole("button", { name: "Actions for this file" })
          .click();
      await actionSearch.fill("custom media");
      await englishAction.press("Enter");
    }
    await findDeclarationsOnLine("@media not (--breakpoint)", 14);
    const firstDeclaration = englishResults.getByRole("button", {
      name: /1:22.*25em/,
    });
    await firstDeclaration.waitFor();
    await englishResults.getByRole("button", { name: /3:17.*false/ }).waitFor();
    const heading = await englishResults
      .getByRole("heading", { name: "Declarations" })
      .boundingBox();
    const close = await englishResults
      .getByRole("button", { name: "Close" })
      .boundingBox();
    assert.ok(
      heading &&
        close &&
        (heading.x + heading.width <= close.x ||
          heading.y + heading.height <= close.y),
    );
    for (const control of [englishAction, englishResults])
      assert.ok(
        await control.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      );
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en.png` });
    await english.keyboard.press("Tab");
    await english.keyboard.press("Tab");
    assert.ok(
      await firstDeclaration.evaluate(
        (button) => button === document.activeElement,
      ),
    );
    await english.keyboard.press("Enter");
    await englishEditor.locator(".monaco-editor.focused").waitFor();
    await english.keyboard.insertText("/* selected */");
    await englishLines
      .filter({ hasText: "@custom-media /* selected */--breakpoint" })
      .waitFor();
    assert.equal(await readFile(join(session.cwd, postcss), "utf8"), theme);

    await findDeclarationsOnLine("@media not (--breakpoint)", 14);
    await englishResults.getByRole("button", { name: /3:17.*false/ }).waitFor();
    await english.getByRole("button", { name: "Files", exact: true }).click();
    const leavingFile = english.waitForEvent("dialog");
    const openPcss = english.getByTitle(pcss, { exact: true }).click();
    const confirmation = await leavingFile;
    assert.equal(
      confirmation.message(),
      "Leave this file with unsaved changes?",
    );
    await confirmation.accept();
    await openPcss;
    await englishResults.waitFor({ state: "hidden" });
    await findDeclarationsOnLine("@media (--breakpoint)", 10);
    await englishResults
      .getByText("No matching declaration in this file.")
      .waitFor();
    await english.keyboard.press("Escape");
    await englishResults.waitFor({ state: "hidden" });
    await englishEditor.locator(".monaco-editor.focused").waitFor();
    await english.keyboard.press(`${modifier}+Home`);
    await english.keyboard.insertText(
      `/*${"x".repeat(12_000)}*/${declaration}\n`,
    );
    await findDeclarationsOnLine("@media (--breakpoint)", 10);
    const excerpt = english.getByText(
      /Line 1, column 12019.*Definition beyond the editor’s rendered text/,
    );
    await excerpt.waitFor();
    await english
      .locator("mark")
      .filter({ hasText: /^--breakpoint$/ })
      .waitFor();
    assert.equal(
      await readFile(join(session.cwd, pcss), "utf8"),
      "@media (--breakpoint) { }\n",
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await service.shutdown();
    await rm(scratch, { recursive: true, force: true });
  }
});
