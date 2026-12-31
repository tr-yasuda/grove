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
const original = "9. 準備\n9. 実行\n   - 入力\n9. 確認\n";
const sequential = "9. 準備\n10. 実行\n    - 入力\n11. 確認\n";
const screenshots = process.env.GROVE_LIST_SCREENSHOTS;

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

void test("手順の番号を振り直して子項目を保ち、一度の Undo で元に戻す", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-list-"));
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
        `${locale}、幅 ${width}px でリストの開始番号と書式を変える`,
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
            const name = label(
              "Markdown のリスト番号",
              "Markdown list numbering",
            );
            const dialog = page.getByRole("dialog", { name, exact: true });
            const open = page.getByRole("button", { name, exact: true });
            const apply = dialog.getByRole("button", {
              name: label("反映", "Apply"),
              exact: true,
            });
            const focusEditor = () =>
              page.waitForFunction(() =>
                Boolean(document.activeElement?.closest(".gc-file-host")),
              );
            await editor.locator(".view-line").first().click();
            await page.keyboard.press("Control+Home");
            const fileActions = page.getByRole("button", {
              name: label("このファイルの操作", "Actions for this file"),
              exact: true,
            });
            await fileActions.click();
            await page
              .getByRole("searchbox", {
                name: label("ファイルの操作を検索", "Search file actions"),
              })
              .fill(label("リスト番号", "numbering"));
            await open.click();
            await dialog.getByText("10. 実行", { exact: true }).waitFor();
            if (screenshots)
              await page.screenshot({ path: `${screenshots}-${locale}.png` });
            await apply.press("Enter");
            await focusEditor();
            assert.equal(await copyEditorText(page), sequential);
            await page.keyboard.press("Control+z");
            assert.equal(await copyEditorText(page), original);
            await open.press("Enter");
            const start = dialog.getByRole("textbox", {
              name: label("開始番号", "Start at"),
            });
            await start.fill("1");
            await dialog
              .getByRole("radio", { name: label("同じ番号", "Repeat") })
              .check();
            await dialog.getByText("1. 確認", { exact: true }).waitFor();
            await apply.click();
            await focusEditor();
            assert.equal(
              await copyEditorText(page),
              original.replaceAll("9.", "1."),
            );
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await open.press("Enter");
            await dialog.getByRole("alert").waitFor();
            assert.ok(await apply.isDisabled());
            await page.keyboard.press("Escape");
            await focusEditor();
            assert.equal(
              await copyEditorText(page),
              original.replaceAll("9.", "1."),
            );
            assert.equal(
              await readFile(join(session.cwd, file), "utf8"),
              original,
            );
            assert.deepEqual(remoteRequests, []);
            const formatTitle = label(
              "Markdown のリスト形式",
              "Markdown list format",
            );
            const formatDialog = page.getByRole("dialog", {
              name: formatTitle,
            });
            const applyFormat = formatDialog.getByRole("button", {
              name: label("反映", "Apply"),
              exact: true,
            });
            await page.keyboard.press("Control+a");
            await page.keyboard.insertText("準備\n実行\n確認");
            await page.keyboard.press("Control+a");
            await page.keyboard.press("Shift+F10");
            await page
              .getByRole("menuitem", { name: new RegExp(formatTitle) })
              .click({ delay: 120 });
            await formatDialog.getByText("- 実行", { exact: true }).waitFor();
            await formatDialog
              .getByRole("radio", {
                name: label("チェックリスト", "Checklist"),
              })
              .check();
            await formatDialog
              .getByText("- [ ] 実行", { exact: true })
              .waitFor();
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-tasks.png",
              });
            await applyFormat.click();
            await focusEditor();
            await editor
              .locator(".view-line")
              .filter({ hasText: /-\s+\[\s\]\s+確認/ })
              .waitFor();
            await page
              .getByRole("searchbox", {
                name: label("ファイルの操作を検索", "Search file actions"),
              })
              .fill("");
            await page
              .getByRole("button", {
                name: label("プレビュー", "Preview"),
                exact: true,
              })
              .click();
            const preview = page.locator(".document-preview");
            const checks = preview.getByRole("img", {
              name: label("未完了", "Incomplete"),
            });
            await checks.nth(2).waitFor();
            assert.equal(await checks.count(), 3);
            await fileActions.click();
            await page
              .getByRole("searchbox", {
                name: label("ファイルの操作を検索", "Search file actions"),
              })
              .waitFor({ state: "hidden" });
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-preview.png",
              });
            await editor.locator(".view-line").first().click();
            await page.keyboard.press("Control+a");
            await page.keyboard.press("Shift+F10");
            await page
              .getByRole("menuitem", { name: new RegExp(formatTitle) })
              .click({ delay: 120 });
            await formatDialog
              .getByRole("radio", {
                name: label("番号付きリスト", "Numbered list"),
                exact: true,
              })
              .check();
            await formatDialog
              .getByText("2. [ ] 実行", { exact: true })
              .waitFor();
            await applyFormat.press("Enter");
            await focusEditor();
            assert.equal(
              await copyEditorText(page),
              "1. [ ] 準備\n2. [ ] 実行\n3. [ ] 確認",
            );
            await page.keyboard.press("Control+z");
            assert.equal(
              await copyEditorText(page),
              "- [ ] 準備\n- [ ] 実行\n- [ ] 確認",
            );
            await page.keyboard.press("Control+z");
            assert.equal(await copyEditorText(page), "準備\n実行\n確認");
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
