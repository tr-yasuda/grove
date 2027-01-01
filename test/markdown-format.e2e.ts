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

const file = "intake.md";
const original = "先頭の語を確認\n次の行\n";
const screenshots = process.env.GROVE_FORMAT_SCREENSHOTS;

async function copyEditorText(page: Page) {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await page.waitForFunction(
    async () => (await navigator.clipboard.readText()) !== "",
  );
  const text = await page.evaluate(() => navigator.clipboard.readText());
  await page.keyboard.press("ArrowLeft");
  return text;
}

void test("Markdown の選択範囲の書式を切り替え一度の Undo で戻す", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-format-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  await mkdir(repo);
  await writeFile(join(repo, file), original);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["add", file], { cwd: repo });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "Initial"], {
    cwd: repo,
  });
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const session = await service.api.create(repo, "手順書");
  const browser = await launchChromium();
  try {
    for (const { locale, width } of [
      { locale: "ja", width: 1280 },
      { locale: "en", width: 390 },
    ]) {
      await context.test(
        `${locale}、幅 ${width}px で選択した語の書式を変える`,
        async () => {
          const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
          const page = await browser.newPage({
            viewport: { width, height: 780 },
          });
          page.setDefaultTimeout(5_000);
          const pageErrors: string[] = [];
          const remoteRequests: string[] = [];
          page.on("pageerror", (error) => pageErrors.push(error.message));
          page.on("request", (request) => {
            if (/^https?:/.test(request.url()))
              remoteRequests.push(request.url());
          });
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
            await page.goto(
              new URL("../dist/index.html", import.meta.url).href,
            );
            const editor = page.locator('.gc-file-host[aria-busy="false"]');
            const name = label("Markdown の書式", "Format Markdown");
            const dialog = page.getByRole("dialog", { name, exact: true });
            const open = async () => {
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
                .fill(label("太字", "bold"));
              await page.getByRole("button", { name, exact: true }).click();
              await dialog.waitFor();
            };
            const apply = async (ja: string, en: string) => {
              await dialog
                .getByRole("button", { name: label(ja, en), exact: true })
                .click();
              await dialog.waitFor({ state: "hidden" });
              await page.waitForFunction(() =>
                Boolean(document.activeElement?.closest(".gc-file-host")),
              );
            };
            const line = editor.locator(".view-line").first();
            await line.locator("span span").first().click();
            await page.keyboard.press("Control+Home");
            for (let i = 0; i < 2; i++)
              await page.keyboard.press("Shift+ArrowRight");
            await page.keyboard.press("Shift+F10");
            const insertLabel = label(
              "Markdown リンクを挿入",
              "Insert Markdown link",
            );
            await page
              .getByRole("menuitem", { name: insertLabel, exact: true })
              .click({ delay: 120 });
            const insertion = page.getByRole("dialog", { name: insertLabel });
            const url = insertion.getByRole("textbox", {
              name: label("リンク先", "Link destination"),
            });
            await url.waitFor();
            assert(
              await url.evaluate((field) => field === document.activeElement),
            );
            await page.evaluate(() =>
              navigator.clipboard.writeText("https://example.test/\nsecond"),
            );
            await page.keyboard.press("Control+v");
            await insertion.getByRole("alert").waitFor();
            assert.equal(await url.inputValue(), "");
            await page.evaluate(() =>
              navigator.clipboard.writeText("guide.md#setup"),
            );
            await page.keyboard.press("Control+v");
            await page.waitForFunction(
              () =>
                document.querySelector<HTMLInputElement>(
                  "[data-dialog-initial-focus]",
                )?.value === "guide.md#setup",
            );
            const titleInput = insertion.getByRole("textbox", {
              name: label("タイトル（任意）", "Title (optional)"),
            });
            await titleInput.fill("使い方");
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-link.png",
              });
            await titleInput.press("Enter");
            await insertion.waitFor({ state: "hidden" });
            await line
              .filter({ hasText: '[先頭](guide.md#setup "使い方")の語を確認' })
              .waitFor();
            await page.keyboard.press("Control+z");
            await line.filter({ hasText: /^先頭の語を確認$/ }).waitFor();
            await page.keyboard.press("Control+Home");
            for (let i = 0; i < 2; i++)
              await page.keyboard.press("Shift+ArrowRight");
            await open();
            if (screenshots)
              await page.screenshot({ path: `${screenshots}-${locale}.png` });
            await apply("太字", "Bold");
            await line.filter({ hasText: "**先頭**の語を確認" }).waitFor();
            await page.keyboard.press("Shift+F10");
            await page.getByRole("menuitem", { name }).click({ delay: 120 });
            await apply("太字", "Bold");
            await line.filter({ hasText: /^先頭の語を確認$/ }).waitFor();
            await page.keyboard.press("Control+z");
            assert.equal(
              await copyEditorText(page),
              "**先頭**の語を確認\n次の行\n",
            );
            await page.keyboard.press("Control+z");
            assert.equal(await copyEditorText(page), original);
            await page.keyboard.press("Control+Home");
            await open();
            await dialog
              .getByRole("combobox", {
                name: label("段落の書式", "Paragraph style"),
              })
              .waitFor();
            assert.equal(
              await dialog
                .getByRole("button", { name: label("太字", "Bold") })
                .count(),
              0,
            );
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
            await page.waitForFunction(() =>
              Boolean(document.activeElement?.closest(".gc-file-host")),
            );
            assert.equal(await copyEditorText(page), original);
            for (const [ja, en, marker] of [
              ["斜体", "Italic", "*"],
              ["取り消し線", "Strikethrough", "~~"],
              ["インラインコード", "Inline code", "`"],
            ]) {
              await page.keyboard.press("Control+Home");
              await page.keyboard.press("End");
              await page.keyboard.press("Shift+ArrowLeft");
              await page.keyboard.press("Shift+ArrowLeft");
              await open();
              await apply(ja, en);
              assert.equal(
                await copyEditorText(page),
                `先頭の語を${marker}確認${marker}\n次の行\n`,
              );
              await page.keyboard.press("Control+z");
              assert.equal(await copyEditorText(page), original);
            }
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("Shift+End");
            await open();
            await apply("太字", "Bold");
            await page
              .getByRole("button", {
                name: label("プレビュー", "Preview"),
                exact: true,
              })
              .press("Enter");
            await page
              .locator(".document-preview strong")
              .filter({ hasText: "先頭の語を確認" })
              .waitFor();
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-preview.png`,
              });
            await line.locator("span span").first().click();
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("Shift+End");
            await open();
            await apply("太字", "Bold");
            await line.filter({ hasText: /^先頭の語を確認$/ }).waitFor();
            await page.keyboard.press("Control+z");
            assert.equal(
              await copyEditorText(page),
              "**先頭の語を確認**\n次の行\n",
            );
            await page.keyboard.press("Control+a");
            await page.keyboard.insertText("導入\n\n準備\n\n次の行");
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("Shift+F10");
            await page.getByRole("menuitem", { name }).click({ delay: 120 });
            const paragraph = dialog.getByRole("combobox", {
              name: label("段落の書式", "Paragraph style"),
            });
            await paragraph.selectOption("2");
            await dialog.getByText("## 準備", { exact: true }).waitFor();
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-level.png",
              });
            await apply("反映", "Apply");
            const heading = page
              .locator(".document-preview h2")
              .filter({ hasText: "準備" });
            await heading.waitFor();
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-result.png",
              });
            await open();
            await paragraph.selectOption("3");
            await apply("反映", "Apply");
            await page
              .locator(".document-preview h3")
              .filter({ hasText: "準備" })
              .waitFor();
            await open();
            await paragraph.selectOption("0");
            await apply("反映", "Apply");
            assert.equal(await copyEditorText(page), "導入\n\n準備\n\n次の行");
            await page.keyboard.press("Control+z");
            assert.equal(
              await copyEditorText(page),
              "導入\n\n### 準備\n\n次の行",
            );
            assert.equal(
              await readFile(join(session.cwd, file), "utf8"),
              original,
            );
            assert.deepEqual(remoteRequests, []);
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
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
