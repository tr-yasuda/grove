import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test(
  "HTML のタグから同名の登録を選び、版と下書きを守って登録行へ移動する",
  { timeout: 90_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-custom-elements-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const repository = join(scratch, "repo");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const htmlPath = "index.html";
    const scriptPath = "card.ts";
    const source = "<order-card>領収書</order-card>\n";
    const registration = `class OrderCard extends HTMLElement {}

customElements.define("order-card", OrderCard);
`;
    try {
      await mkdir(repository);
      await writeFile(join(repository, htmlPath), source);
      await writeFile(join(repository, scriptPath), registration);
      await writeFile(join(repository, ".gitignore"), "!/alternate.js\n");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", "--force", "--", htmlPath, scriptPath, ".gitignore");
      git(...testGitIdentity, "commit", "-qm", "カスタム要素を使う画面");
      const session = await service.api.create(repository, "領収書を編集");
      const checkout = service.store.get(session.id).cwd;
      await writeFile(
        join(checkout, "alternate.js"),
        'window.customElements.define("order-card", Card);\n',
      );
      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_CUSTOM_ELEMENT_SCREENSHOTS;
        async function openPage(
          locale: "ja" | "en",
          width: number,
          height: number,
        ) {
          const page = await browser.newPage({ viewport: { width, height } });
          page.setDefaultTimeout(10_000);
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
            ({ id, htmlPath, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(htmlPath));
              window.grove = { invoke: window.invoke, on: () => () => {} };
            },
            { id: session.id, htmlPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          return page;
        }
        const editorOf = (page: Page) =>
          page.locator('.gc-file-host[aria-busy="false"]');
        const htmlLineOf = (page: Page) =>
          editorOf(page).locator(".view-line").filter({ hasText: "領収書" });
        async function placeCursorOnTag(page: Page) {
          await htmlLineOf(page).click();
          await page.keyboard.press("Home");
          await page.keyboard.press("ArrowRight");
        }
        const page = await openPage("ja", 1340, 800);
        const editor = editorOf(page);
        const title = "カスタム要素の登録を探す";
        const search = page.getByRole("button", { name: title });
        const results = page.getByRole("region", { name: title });
        const target = results.getByRole("button", { name: "card.ts:3:1" });
        await placeCursorOnTag(page);
        await search.click();
        await results
          .getByRole("button", { name: "alternate.js:1:1" })
          .waitFor();
        await target.waitFor();
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-ja.png` });
        await writeFile(
          join(checkout, scriptPath),
          `// 登録が次の行へ移動した\n${registration}`,
        );
        await target.click();
        await results
          .getByRole("alert")
          .filter({ hasText: "ファイルが変更された" })
          .waitFor();
        await htmlLineOf(page).waitFor();
        await results.getByRole("button", { name: "再検索" }).click();
        const moved = results.getByRole("button", { name: "card.ts:4:1" });
        await moved.waitFor();
        await writeFile(
          join(checkout, htmlPath),
          `${source}<!-- 外部で編集 -->\n`,
        );
        await moved.click();
        await results
          .getByRole("alert")
          .filter({ hasText: "ファイルが変更された" })
          .waitFor();
        await writeFile(join(checkout, htmlPath), source);
        await page.keyboard.press("Escape");
        await editor.locator(".monaco-editor.focused").waitFor();

        await page.keyboard.press("End");
        await page.keyboard.insertText("<!--下書き-->");
        await placeCursorOnTag(page);
        await search.click();
        await moved.click();
        await results
          .getByRole("alert")
          .filter({ hasText: "編集中のファイルを保存" })
          .waitFor();
        await htmlLineOf(page).filter({ hasText: "下書き" }).waitFor();
        assert.equal(await readFile(join(checkout, htmlPath), "utf8"), source);
        await page.keyboard.press("Escape");
        await editor.locator(".monaco-editor.focused").waitFor();
        await page.keyboard.press("Control+z");
        await page.getByText("保存済み", { exact: true }).waitFor();
        await placeCursorOnTag(page);
        await search.click();
        await moved.click();
        const registrationLine = editor
          .locator(".view-line")
          .filter({ hasText: 'customElements.define("order-card"' });
        await registrationLine.waitFor();
        await editor.locator(".monaco-editor.focused").waitFor();
        await page.keyboard.insertText("/* 登録へ移動 */");
        await registrationLine.filter({ hasText: "登録へ移動" }).waitFor();
        assert.match(
          await registrationLine.innerText(),
          /^\/\*\s登録へ移動\s\*\/customElements/,
        );

        const english = await openPage("en", 900, 700);
        await htmlLineOf(english).click();
        await english.keyboard.press("End");
        await english.keyboard.press("ArrowLeft");
        const englishTitle = "Find custom element registrations";
        await english.getByRole("button", { name: englishTitle }).click();
        const englishResults = english.getByRole("region", {
          name: englishTitle,
        });
        const alternate = englishResults.getByRole("button", {
          name: "alternate.js:1:1",
        });
        await alternate.waitFor();
        for (let tabs = 0; tabs < 3; tabs++)
          await english.keyboard.press("Tab");
        assert.ok(
          await alternate.evaluate(
            (button) => document.activeElement === button,
          ),
        );
        if (screenshots)
          await english.screenshot({ path: `${screenshots}-en.png` });
        await english.keyboard.press("Enter");
        await editorOf(english)
          .locator(".view-line")
          .filter({ hasText: "window.customElements" })
          .waitFor();
        await editorOf(english).locator(".monaco-editor.focused").waitFor();
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
