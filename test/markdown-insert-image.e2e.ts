import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "docs/start.md";
const source = "手順図\n";
const screenshots = process.env.GROVE_INSERT_IMAGE_SCREENSHOTS;
void test("Markdown の選択部分に相対画像を挿入して取り消す", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const scratch = await mkdtemp(join(tmpdir(), "grove-md-insert-image-"));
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
  await writeFile(join(repo, "broken.png"), "not a PNG");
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
    await context.test(`${locale}、幅 ${width}px で画像を選ぶ`, async () => {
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

        const line = editor.locator(".view-line").first();
        await line.click();
        await page.keyboard.press("Control+Home");
        await page.keyboard.press("Shift+End");
        const name = label("Markdown 画像を挿入", "Insert Markdown image");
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
          .fill(label("画像", "image"));
        await page.getByRole("button", { name, exact: true }).click();
        const dialog = page.getByRole("dialog", { name, exact: true });
        const alt = dialog.getByLabel(
          label("代替テキスト", "Alternative text"),
          { exact: true },
        );
        assert.equal(await alt.inputValue(), "手順図");
        await dialog.getByRole("radio", { name: "broken.png" }).check();
        const insert = dialog.getByRole("button", {
          name: label("挿入", "Insert"),
          exact: true,
        });
        await insert.click();
        await dialog.getByRole("alert").waitFor();
        assert.equal(await alt.inputValue(), "手順図");
        await dialog
          .getByLabel(label("画像を検索", "Find an image"))
          .fill("chart");
        const choice = dialog.getByRole("radio", { name: "chart #1.png" });
        await choice.press("Space");
        assert.equal(await dialog.getByRole("alert").count(), 0);
        await dialog
          .getByLabel(label("タイトル（任意）", "Title (optional)"))
          .fill("Build status");
        if (screenshots)
          await page.screenshot({ path: screenshots + "-" + locale + ".png" });
        await insert.click();
        await dialog.waitFor({ state: "hidden" });
        await editor
          .locator(".view-line")
          .filter({ hasText: /chart%20%231\.png/ })
          .waitFor();
        assert.deepEqual(reads, [
          [session.id, "broken.png"],
          [session.id, "chart #1.png"],
        ]);
        assert.equal(
          (await line.innerText()).replaceAll("\u00a0", " "),
          '![手順図](../chart%20%231.png "Build status")',
        );
        await page.keyboard.press("Control+z");
        await line.filter({ hasText: /^手順図$/ }).waitFor();
        assert.equal(await readFile(join(session.cwd, file), "utf8"), source);
        assert.deepEqual(pageErrors, []);
        assert.deepEqual(remoteRequests, []);
      } catch (error) {
        if (screenshots)
          await page
            .screenshot({ path: screenshots + "-" + locale + "-error.png" })
            .catch(() => {});
        throw error;
      } finally {
        await page.close();
      }
    });
  }
});
