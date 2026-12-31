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
const source = "# Setup\n\n[手順](#setup)\n";
const screenshots = process.env.GROVE_USAGE_SCREENSHOTS;
void test("見出しのリンク元へ移動し、未保存の編集中は現在の原稿だけを調べる", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const scratch = await mkdtemp(join(tmpdir(), "grove-md-usages-"));
  resources.defer(() => rm(scratch, { recursive: true, force: true }));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  await mkdir(repo);
  await mkdir(join(repo, "docs"));
  await writeFile(join(repo, file), source);
  const browser = await launchChromium();
  resources.defer(() => browser.close());
  await writeFile(
    join(repo, "index.md"),
    "# 関連資料\n\n- [インストール](docs/start.md#setup)\n\n`[例](docs/start.md#setup)`\n",
  );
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
  const session = await service.api.create(repo, "見出しの参照");

  for (const { locale, width } of [
    { locale: "ja", width: 1280 },
    { locale: "en", width: 390 },
  ]) {
    await context.test(
      `${locale}、幅 ${width}px でリンク元を選ぶ`,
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

          const line = editor.locator(".view-line").first();
          await line.click();
          await page.keyboard.press("Control+Home");
          const name = label("見出しへのリンクを検索", "Find links to heading");
          const panel = page.getByRole("region", { name, exact: true });
          async function search() {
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
              .fill(label("見出しへのリンク", "links to heading"));
            await page.getByRole("button", { name, exact: true }).click();
            await panel.waitFor();
          }
          await search();
          const local = panel.getByRole("button", { name: /start.md:3:1/ });
          const other = panel.getByRole("button", { name: /index.md:3:3/ });
          await other.waitFor();
          await local.waitFor();
          assert.equal(await panel.locator("li").count(), 2);
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + ".png",
            });
          await local.click();
          await panel.waitFor({ state: "hidden" });
          await page.keyboard.insertText("原稿");
          await editor
            .locator(".view-line")
            .filter({ hasText: "原稿[手順]" })
            .waitFor();
          await page.keyboard.press("Control+Home");
          await search();
          await panel.getByRole("button", { name: /start.md:3:3/ }).waitFor();
          assert.equal(await other.count(), 0);
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-dirty.png",
            });
          await panel
            .getByRole("button", {
              name: label("閉じる", "Close"),
              exact: true,
            })
            .press("Escape");
          await panel.waitFor({ state: "hidden" });
          await page.keyboard.press("Control+z");
          await editor
            .locator(".view-line")
            .filter({ hasText: /^\[手順\]/ })
            .waitFor();
          await page.keyboard.press("Control+Home");
          await search();
          await other.click();
          await editor
            .locator(".view-line")
            .filter({ hasText: "関連資料" })
            .waitFor();
          await page.keyboard.insertText("参照");
          await editor
            .locator(".view-line")
            .filter({ hasText: "参照[インストール]" })
            .waitFor();
          await page.keyboard.press("Control+z");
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
      },
    );
  }
});
