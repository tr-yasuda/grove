import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "docs/start.md";
const source = [
  "# 開始 / Start",
  "",
  "[![バッジ](badge.svg)](guide.md) [準備 / Setup][setup]",
  "",
  "[未作成 / Missing](../guide.md#作業)",
  "",
  "[先頭 / Start](./start.md#開始--start)",
  "",
  "[外部 / External](https://example.invalid) [範囲外](../../outside.md)",
  "",
  "[setup]: ../guide.md#準備-1",
].join("\n");
const screenshots = process.env.GROVE_LINK_SCREENSHOTS;
void test("プレビューからリンク先の原稿を開き、未保存時や見出しの欠落時は元の文書を保つ", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-links-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  await mkdir(repo);
  await mkdir(join(repo, "docs"));
  await writeFile(join(repo, file), source);
  await writeFile(
    join(repo, "guide.md"),
    "\uFEFF# 準備\n初回\n\n## 準備\n再開するときの手順 / Resume",
  );
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "Initial"], {
    cwd: repo,
  });
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const session = await service.api.create(repo, "手順書のリンク");
  const browser = await launchChromium();
  try {
    for (const { locale, width } of [
      { locale: "ja", width: 1280 },
      { locale: "en", width: 390 },
    ]) {
      await context.test(
        `${locale}、幅 ${width}px でリンクを開く`,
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

            const preview = page.locator(".document-preview");
            const open = page.getByRole("button", {
              name: label("プレビュー", "Preview"),
              exact: true,
            });
            const setup = preview.getByRole("link", { name: "準備 / Setup" });
            const notice = page.locator(".gc-live-markdown").getByRole("alert");
            await open.click();
            await setup.waitFor();
            assert.equal(await preview.getByRole("link").count(), 3);
            await preview
              .getByRole("link", { name: "未作成 / Missing" })
              .click();
            await notice
              .getByText(
                /見出しが見つかりません|Could not find the linked heading/,
              )
              .waitFor();
            await editor.locator(".view-line").first().click();
            await page.keyboard.press("Control+End");
            await page.keyboard.press("Enter");
            await page.keyboard.insertText("下書き / Draft " + locale);
            await preview
              .getByText("下書き / Draft " + locale, { exact: false })
              .waitFor();
            await setup.click();
            await notice
              .getByText(/保存してから|Save the current file/)
              .waitFor();
            assert((await preview.innerText()).includes("下書き"));
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-draft.png",
              });
            await preview.getByRole("link", { name: "先頭 / Start" }).click();
            assert(
              await preview
                .getByRole("heading")
                .evaluate((el) => el === document.activeElement),
            );
            await editor.locator(".view-line").first().click();
            await page.keyboard.press("Control+End");
            await page.keyboard.press("Control+s");
            await page
              .getByText(label("保存済み", "Saved"), { exact: true })
              .first()
              .waitFor();
            await preview.focus();
            await page.keyboard.press("Tab");
            assert(await setup.evaluate((el) => el === document.activeElement));
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-link.png",
              });
            await page.keyboard.press("Enter");
            await preview.waitFor({ state: "hidden" });
            await editor
              .locator(".view-line")
              .filter({ hasText: "Resume" })
              .waitFor();
            await editor
              .locator(":focus")
              .first()
              .waitFor({ state: "attached" });
            await page.evaluate(() => navigator.clipboard.writeText(""));
            await page.keyboard.press("Shift+End");
            await page.keyboard.press("Control+c");
            await page.waitForFunction(
              async () => (await navigator.clipboard.readText()) !== "",
            );
            assert.equal(
              await page.evaluate(() => navigator.clipboard.readText()),
              "## 準備",
            );
            if (screenshots)
              await page.screenshot({
                path: screenshots + "-" + locale + "-opened.png",
              });
            assert.deepEqual(pageErrors, []);
            assert.deepEqual(remoteRequests, []);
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
