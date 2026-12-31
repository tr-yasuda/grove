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
const externalUrl = "https://example.invalid/intake";
const original = [
  "# 手順 / Intake",
  "",
  "## 準備 / Prepare",
  "",
  ...Array.from(
    { length: 30 },
    (_, index) => `作業 ${index + 1} の前に、依頼内容を確認します。\n`,
  ),
  "## 補足 / Notes",
  "",
  `[外部の資料 / External guide](${externalUrl})`,
  "",
].join("\n");
const draft = `${original}\n## 送信記録 / Delivery log`;
const screenshots = process.env.GROVE_CONTENTS_SCREENSHOTS;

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

void test("未保存の Markdown に目次を挿入し、一度の Undo で除外を戻し、更新後の見出しへ移動する", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-contents-"));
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
  const session = await service.api.create(repo, "手順書の目次");
  const browser = await launchChromium();
  try {
    for (const { locale, width } of [
      { locale: "ja", width: 1280 },
      { locale: "en", width: 390 },
    ]) {
      await context.test(
        `${locale}、幅 ${width}px で目次を編集して見出しに移動する`,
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
            const name = label("Markdown の目次", "Markdown table of contents");
            const dialog = page.getByRole("dialog", { name, exact: true });
            const open = page.getByRole("button", { name, exact: true });
            const insert = dialog.getByRole("button", {
              name: label("挿入", "Insert"),
              exact: true,
            });
            const includeNotes = dialog.getByRole("checkbox", {
              name: /補足 \/ Notes/,
            });
            const preview = page.locator(".document-preview");
            const openPreview = page.getByRole("button", {
              name: label("プレビュー", "Preview"),
              exact: true,
            });
            const focusEditor = () =>
              page.waitForFunction(() =>
                Boolean(document.activeElement?.closest(".gc-file-host")),
              );

            await editor.locator(".view-line").first().click();
            await page.keyboard.press("Control+End");
            await page.keyboard.insertText("\n## 送信記録 / Delivery log");
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await open.press("Enter");
            await includeNotes.waitFor();
            assert(await includeNotes.isChecked());
            await includeNotes.press("Space");
            await dialog
              .getByRole("button", {
                name: label("キャンセル", "Cancel"),
                exact: true,
              })
              .press("Enter");
            await dialog.waitFor({ state: "hidden" });
            await focusEditor();
            assert.equal(await copyEditorText(page), draft);

            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await open.press("Enter");
            assert(await includeNotes.isChecked());
            await includeNotes.press("Space");
            assert.equal(await includeNotes.isChecked(), false);
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-insert.png`,
              });
            await insert.press("Enter");
            await dialog.waitFor({ state: "hidden" });
            await focusEditor();
            const inserted = await copyEditorText(page);
            assert.match(
              inserted,
              /<!-- TOC -->\n[\s\S]*\[送信記録 \/ Delivery log\]\(#送信記録--delivery-log\)[\s\S]*<!-- TOC -->/,
            );
            assert.match(inserted, /<!-- omit from toc -->\n## 補足 \/ Notes/);
            assert.doesNotMatch(inserted, /\[補足 \/ Notes\]\(/);
            await page.keyboard.press("Control+z");
            assert.equal(await copyEditorText(page), draft);

            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await open.press("Enter");
            assert(await includeNotes.isChecked());
            await insert.press("Enter");
            await dialog.waitFor({ state: "hidden" });
            await focusEditor();
            await page.keyboard.press("Control+End");
            await page.keyboard.press("Shift+Home");
            await page.keyboard.insertText("## 送信完了 / Delivered");
            await open.press("Enter");
            await dialog
              .getByRole("checkbox", { name: /送信完了 \/ Delivered/ })
              .waitFor();
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-update.png`,
              });
            await dialog
              .getByRole("button", {
                name: label("更新", "Update"),
                exact: true,
              })
              .press("Enter");
            await dialog.waitFor({ state: "hidden" });
            await focusEditor();
            const updated = await copyEditorText(page);
            assert.equal(updated.match(/<!-- TOC -->/g)?.length, 2);
            assert.match(updated, /\[補足 \/ Notes\]\(/);
            assert.doesNotMatch(updated, /送信記録 \/ Delivery log/);
            await openPreview.press("Enter");
            const heading = preview.getByRole("heading", {
              name: "送信完了 / Delivered",
              exact: true,
            });
            const tocLink = preview.getByRole("link", {
              name: "送信完了 / Delivered",
              exact: true,
            });
            await tocLink.waitFor();
            const originalLocation = page.url();
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-preview.png`,
              });
            await preview
              .getByRole("link", { name: "補足 / Notes", exact: true })
              .focus();
            await page.keyboard.press("Tab");
            assert(
              await tocLink.evaluate(
                (element) => element === document.activeElement,
              ),
            );
            await page.keyboard.press("Enter");
            assert(
              await heading.evaluate(
                (element) => element === document.activeElement,
              ),
            );
            assert(await preview.evaluate((element) => element.scrollTop > 0));
            await editor
              .locator(".view-line")
              .filter({ hasText: /^##.*送信完了.*Delivered/ })
              .waitFor({ state: "visible" });
            assert.equal(page.url(), originalLocation);
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-heading.png`,
              });

            const external = preview.getByText("外部の資料 / External guide", {
              exact: true,
            });
            assert.equal(
              await preview
                .getByRole("link", { name: "外部の資料 / External guide" })
                .count(),
              0,
            );
            assert.equal(await preview.locator("a[href]").count(), 0);
            await external.click();
            assert.equal(page.url(), originalLocation);
            assert.equal(page.context().pages().length, 1);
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
