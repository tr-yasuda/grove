import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const original = "# 手順\n\nconst value = 0;\n  value;\n\n続き\n";
const draft = "# 手順\n\nconst value = 1;\n  value;\n\n続き\n";
const wrapped = "# 手順\n\n```ts\nconst value = 1;\n  value;\n```\n\n続き\n";
const screenshots = process.env.GROVE_BLOCK_SCREENSHOTS;
const locales = [
  { locale: "ja", width: 1280, file: "intake-ja.md" },
  { locale: "en", width: 390, file: "intake-en.md" },
];

async function copyEditorText(page: Page, wholeDocument = true) {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  if (wholeDocument) await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  const text = await page.evaluate(() => navigator.clipboard.readText());
  await page.keyboard.press("ArrowLeft");
  return text.replaceAll("\r\n", "\n");
}

void test("未保存の Markdown にコードブロックを作成して Undo と保存を使える", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-code-block-"));
  resources.defer(() => rm(scratch, { recursive: true, force: true }));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  await mkdir(repo);
  const saved = original.replaceAll("\n", "\r\n");
  for (const { file } of locales) await writeFile(join(repo, file), saved);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["add", ...locales.map(({ file }) => file)], {
    cwd: repo,
  });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "Initial"], {
    cwd: repo,
  });
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  resources.defer(async () => {
    await service.shutdown();
    service.store.db.close();
  });
  const session = await service.api.create(repo, "手順書");
  const browser = await launchChromium();
  resources.defer(() => browser.close());

  for (const { locale, width, file } of locales) {
    await context.test(
      `${locale}、幅 ${width}px で選択行を囲み、空行にも挿入する`,
      async () => {
        const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const page = await browser.newPage({
          viewport: { width, height: 780 },
        });
        page.setDefaultTimeout(5_000);
        const pageErrors: string[] = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        try {
          await page
            .context()
            .grantPermissions(["clipboard-read", "clipboard-write"]);
          await page.exposeFunction(
            "invoke",
            (method: string, ...args: unknown[]) => {
              assert(Object.hasOwn(service.api, method), method);
              const operation: unknown = Reflect.get(service.api, method);
              assert(typeof operation === "function", method);
              return Reflect.apply(operation, service.api, args);
            },
          );
          await page.addInitScript(
            ({ sessionId, file, locale }) => {
              if (window !== window.top) return;
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(sessionId));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(file));
              window.grove = { invoke: window.invoke, on: () => () => {} };
            },
            { sessionId: session.id, file, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          const name = label("コードブロックを作成", "Create code block");
          const dialog = page.getByRole("dialog", { name, exact: true });
          const language = dialog.getByRole("textbox", {
            name: label("言語（任意）", "Language (optional)"),
            exact: true,
          });
          const create = dialog.getByRole("button", {
            name: label("作成", "Create"),
            exact: true,
          });
          const focusReturned = () =>
            page.waitForFunction(() =>
              Boolean(document.activeElement?.closest(".gc-file-host")),
            );
          const openFromFileActions = async () => {
            await page
              .getByRole("button", {
                name: label("このファイルの操作", "Actions for this file"),
                exact: true,
              })
              .click();
            await page
              .getByRole("searchbox", {
                name: label("ファイルの操作を検索", "Search file actions"),
              })
              .fill(name);
            await page.getByRole("button", { name, exact: true }).click();
            await dialog.waitFor();
          };
          const selectCodeLines = async () => {
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("Shift+ArrowDown");
            await page.keyboard.press("Shift+ArrowDown");
          };
          const filePath = join(session.cwd, file);
          await editor.locator(".view-line").first().click();
          await page.keyboard.press("Control+Home");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("End");
          await page.keyboard.press("ArrowLeft");
          await page.keyboard.press("Shift+ArrowLeft");
          await page.keyboard.insertText("1");
          assert.equal(await copyEditorText(page), draft);

          await selectCodeLines();
          await openFromFileActions();
          await language.fill("ts");
          await dialog.locator("pre").filter({ hasText: "```ts" }).waitFor();
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });
          await create.click();
          await dialog.waitFor({ state: "hidden" });
          await focusReturned();
          await page.keyboard.press("Shift+End");
          assert.equal(await copyEditorText(page, false), "const value = 1;");
          assert.equal(await copyEditorText(page), wrapped);
          await page.keyboard.press("Control+z");
          assert.equal(await copyEditorText(page), draft);
          assert.equal(await readFile(filePath, "utf8"), saved);

          await page.keyboard.press("Control+End");
          await page.keyboard.press("Shift+F10");
          await page.getByRole("menuitem", { name, exact: true }).click({
            delay: 120,
          });
          await dialog.waitFor();
          assert.equal(await language.inputValue(), "");
          await create.click();
          await dialog.waitFor({ state: "hidden" });
          await focusReturned();
          await page.keyboard.insertText("hello");
          const inserted = await copyEditorText(page);
          assert.equal(inserted, draft + "```\nhello\n```");
          await page.keyboard.press("Control+z");
          const emptyBlock = await copyEditorText(page);
          assert.equal(emptyBlock, inserted.replace("\nhello\n", "\n\n"));
          await page.keyboard.press("Control+z");
          assert.equal(await copyEditorText(page), draft);

          await selectCodeLines();
          await openFromFileActions();
          await language.fill("ts");
          await create.click();
          await dialog.waitFor({ state: "hidden" });
          await focusReturned();
          assert.equal(await readFile(filePath, "utf8"), saved);
          await page.keyboard.press("Control+s");
          await page
            .getByText(label("保存済み", "Saved"), { exact: true })
            .waitFor();
          assert.equal(
            await readFile(filePath, "utf8"),
            wrapped.replaceAll("\n", "\r\n"),
          );
          assert.equal(await readFile(join(repo, file), "utf8"), saved);
          assert.deepEqual(pageErrors, []);
        } catch (error) {
          if (screenshots)
            await page
              .screenshot({ path: `${screenshots}-${locale}-error.png` })
              .catch(() => {});
          throw error;
        } finally {
          await page.close();
        }
      },
    );
  }
});
