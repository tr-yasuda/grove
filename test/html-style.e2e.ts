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

test("HTML のクラス名からリンク先 CSS のセレクターを開く", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-html-style-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const sourcePath = "pages/order.html";
  const stylePath = "css/order.css";
  const source = `<!doctype html>
<base href="/">
<link rel="stylesheet" href="css/order.css?version=2" type="text/css; charset=utf-8">
<link rel="stylesheet" href="css/large.css">
<style type=" text/css ">.receipt { display: none; }</style>
<style>
.receipt { border: 1px solid green; }
</style>
<p class="receipt">領収書</p>
`;
  const stylesheet = `/* Orders */
main .receipt { color: green; }
footer .receipt { color: gray; }
`;
  let browser: Browser | undefined;

  try {
    await mkdir(join(repository, "pages"), { recursive: true });
    await mkdir(join(repository, "css"));
    await writeFile(join(repository, sourcePath), source);
    await writeFile(join(repository, stylePath), stylesheet);
    await writeFile(join(repository, "css/large.css"), "色".repeat(180_000));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "領収書の画面");
    const session = await service.api.create(repository, "領収書を編集");
    const chromium = await launchChromium();
    browser = chromium;
    const errors: string[] = [];
    async function openPage(
      locale: "ja" | "en",
      viewport: { width: number; height: number },
    ) {
      const page = await chromium.newPage({ viewport });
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
        ({ id, sourcePath, locale }) => {
          localStorage.setItem("grove.locale", locale);
          localStorage.setItem("current", JSON.stringify(id));
          localStorage.setItem("editing", "true");
          localStorage.setItem("selected", JSON.stringify(sourcePath));
          window.grove = { invoke: window.invoke, on: () => () => {} };
        },
        { id: session.id, sourcePath, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      return page;
    }
    const activeEditor = (page: Page) =>
      page.locator('.gc-file-host[aria-busy="false"]');
    const htmlClassLine = (page: Page) =>
      activeEditor(page).locator(".view-line").filter({ hasText: "領収書" });
    async function selectClass(page: Page) {
      await htmlClassLine(page).click();
      await page.keyboard.press("Home");
      for (let steps = 0; steps < 12; steps++)
        await page.keyboard.press("ArrowRight");
    }
    const page = await openPage("ja", { width: 1360, height: 850 });
    const editor = activeEditor(page);
    const classLine = htmlClassLine(page);
    const action = page.getByRole("button", { name: "CSS セレクターを探す" });
    const results = page.getByRole("region", { name: "CSS セレクターを探す" });
    const linked = results.getByRole("button", {
      name: /css\/order\.css.*footer \.receipt/,
    });
    const embedded = results.getByRole("button", {
      name: /pages\/order\.html.*\.receipt/,
    });
    const close = results.getByRole("button", { name: "閉じる" });
    const checkout = service.store.get(session.id).cwd;
    const screenshots = process.env.GROVE_HTML_STYLE_SCREENSHOTS;

    await selectClass(page);
    await action.click();
    await linked.waitFor();
    await results
      .getByRole("button", { name: /css\/order\.css.*main \.receipt/ })
      .waitFor();
    await embedded.waitFor();
    await results.getByText(/検索できなかったスタイル/).waitFor();
    if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
    await writeFile(
      join(checkout, sourcePath),
      source.replace("css/order.css", "css/missing.css"),
    );
    await linked.click();
    await results
      .getByRole("alert")
      .filter({ hasText: "ファイルが変更された" })
      .waitFor();
    await classLine.waitFor();
    await writeFile(join(checkout, sourcePath), source);
    await close.click();

    await action.click();
    await linked.waitFor();
    await writeFile(join(checkout, stylePath), `/* new line */\n${stylesheet}`);
    await linked.click();
    await results
      .getByRole("alert")
      .filter({ hasText: "ファイルが変更された" })
      .waitFor();
    await classLine.waitFor();
    await page.keyboard.press("Escape");
    await results.waitFor({ state: "hidden" });
    await editor.locator(".monaco-editor.focused").waitFor();

    await page.keyboard.press("Home");
    await page.keyboard.insertText("<!--未保存-->");
    await classLine.filter({ hasText: "未保存" }).waitFor();
    for (let steps = 0; steps < 12; steps++)
      await page.keyboard.press("ArrowRight");
    await action.click();
    await linked.click();
    await results
      .getByRole("alert")
      .filter({ hasText: "編集中のファイルを保存" })
      .waitFor();
    await embedded.click();
    await editor.locator(".monaco-editor.focused").waitFor();
    await page.keyboard.insertText("/*埋め込み*/");
    assert.match(
      await editor
        .locator(".view-line")
        .filter({ hasText: "埋め込み" })
        .innerText(),
      /^\/\*埋め込み\*\/\.receipt/,
    );
    await classLine.filter({ hasText: "未保存" }).waitFor();
    assert.equal(await readFile(join(checkout, sourcePath), "utf8"), source);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.getByText("保存済み", { exact: true }).waitFor();

    const englishPage = await openPage("en", { width: 900, height: 780 });
    await selectClass(englishPage);
    await englishPage
      .getByRole("button", { name: "Find CSS selectors" })
      .click();
    const cssEditor = activeEditor(englishPage);
    const english = englishPage.getByRole("region", {
      name: "Find CSS selectors",
    });
    const englishLinked = english.getByRole("button", {
      name: /css\/order\.css:4:8.*footer \.receipt/,
    });
    await englishLinked.waitFor();
    for (let step = 0; step < 4; step++)
      await englishPage.keyboard.press("Tab");
    assert.ok(
      await englishLinked.evaluate(
        (button) => button === document.activeElement,
      ),
    );
    if (screenshots)
      await englishPage.screenshot({ path: `${screenshots}-en.png` });
    await englishPage.keyboard.press("Enter");
    await cssEditor
      .locator(".view-line")
      .filter({ hasText: "footer .receipt" })
      .waitFor();
    await cssEditor.locator(".monaco-editor.focused").waitFor();
    await englishPage.keyboard.insertText("/*移動先*/");
    assert.match(
      await cssEditor
        .locator(".view-line")
        .filter({ hasText: "移動先" })
        .innerText(),
      /^footer\s+\/\*移動先\*\/\.receipt/,
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await service.shutdown();
    await rm(scratch, { recursive: true, force: true });
  }
});
