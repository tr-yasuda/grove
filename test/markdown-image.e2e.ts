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
  "# 手順 / Setup",
  "",
  "![外部](https://example.invalid/photo.png)",
  "",
  '<img src="https://example.invalid/other.png">',
  "",
  '<span aria-hidden="true">![装飾](hidden.png)</span>',
  "",
  "![外側](../../outside.png)",
  "",
  '<label><span>挿絵の説明</span> [![手順図](../chart%20%231.png "Build status")](../full.png)</label>',
].join("\n");
const screenshots = process.env.GROVE_IMAGE_SCREENSHOTS;
void test("Markdown のプレビューで指定した作業ツリー画像だけを開き、原稿に戻る", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const scratch = await mkdtemp(join(tmpdir(), "grove-md-image-"));
  resources.defer(() => rm(scratch, { recursive: true, force: true }));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  await mkdir(repo);
  await mkdir(join(repo, "docs"));
  await writeFile(join(repo, file), source);
  const browser = await launchChromium();
  resources.defer(() => browser.close());
  const chart = await browser.newPage({
    viewport: { width: 320, height: 140 },
  });
  await chart.setContent(
    '<body style="background:#112333;color:white;font:20px sans-serif;padding:18px">Build status<div style="background:#299668;width:80%;margin-top:16px;padding:8px">Passed · 8</div></body>',
  );
  await chart.screenshot({ path: join(repo, "chart #1.png") });
  await chart.screenshot({ path: join(repo, "full.png") });
  await chart.close();
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "Initial"], {
    cwd: repo,
  });
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  resources.defer(async () => {
    await service.shutdown();
    service.store.db.close();
  });
  const session = await service.api.create(repo, "手順書の画像");

  for (const { locale, width } of [
    { locale: "ja", width: 1280 },
    { locale: "en", width: 390 },
  ]) {
    await context.test(`${locale}、幅 ${width}px で画像を開く`, async () => {
      const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
      const page = await browser.newPage({
        viewport: { width, height: 780 },
      });
      page.setDefaultTimeout(5_000);
      const pageErrors: string[] = [];
      const remoteRequests: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("request", (request) => {
        if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
      });
      try {
        const reads: unknown[][] = [];
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) => {
            if (method === "image") reads.push(args);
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

        const preview = page.locator(".document-preview");
        const open = page.getByRole("button", {
          name: label("プレビュー", "Preview"),
          exact: true,
        });
        await open.click();
        const action = preview.getByRole("button", {
          name: /(?:画像を表示|Show image).*chart #1\.png/,
        });
        await action.waitFor();
        await preview.getByText("挿絵の説明", { exact: true }).click();
        assert.equal(await page.getByRole("dialog").count(), 0);
        assert.equal(await preview.locator("button").count(), 2);
        assert.deepEqual(reads, []);
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + "-preview.png",
          });
        await action.press("Enter");
        const dialog = page.getByRole("dialog", {
          name: label("Markdown の画像", "Markdown image"),
        });
        const image = dialog.getByRole("img", { name: "手順図" });
        await image.waitFor();
        await image.evaluate(async (image) => {
          if (image instanceof HTMLImageElement) await image.decode();
        });
        assert.deepEqual(reads, [[session.id, "chart #1.png"]]);
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + ".png",
          });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert(
          await action.evaluate((button) => button === document.activeElement),
        );
        await page.keyboard.press("Tab");
        const full = preview.getByRole("button", { name: /full\.png/ });
        assert(
          await full.evaluate((button) => button === document.activeElement),
        );
        await page.keyboard.press("Enter");
        await dialog.getByRole("img").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await editor.locator(".view-line").first().click();
        await page.keyboard.press("Control+End");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
        await page.keyboard.insertText("![下書き](missing.png)");
        const missing = preview.getByRole("button", { name: /missing\.png/ });
        await missing.click();
        await dialog.getByRole("alert").waitFor();
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await editor
          .locator(".view-line")
          .filter({ hasText: "下書き" })
          .waitFor();
        assert.deepEqual(reads, [
          [session.id, "chart #1.png"],
          [session.id, "full.png"],
          [session.id, "docs/missing.png"],
        ]);
        assert.deepEqual(pageErrors, []);
        assert.deepEqual(remoteRequests, []);
      } finally {
        await page.close();
      }
    });
  }
});
