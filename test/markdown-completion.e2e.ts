import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Service } from "../src/service.ts";
import { deferred } from "./deferred.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "docs/start.md";
const source = [
  "# Overview",
  "",
  '[参照](gu.md#準備 "既存")',
  "",
  "[次](../guide.md#)",
  "",
  "[現在](#)",
  "",
  "<div hidden>",
  "",
  "## Hidden",
  "",
  "</div>",
].join("\n");
const screenshots = process.env.GROVE_COMPLETION_SCREENSHOTS;
void test("編集中の Markdown のリンク先をファイルと見出しから補完する", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-completion-"));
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
        `${locale}、幅 ${width}px でリンク先を補完する`,
        async () => {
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
          let reading = false;
          const proceed = deferred<void>();
          let hold = false;
          try {
            await page.exposeFunction(
              "invoke",
              async (method: string, ...args: unknown[]) => {
                if (hold && method === "read" && args[1] === "guide.md") {
                  reading = true;
                  await proceed.promise;
                }
                assert(Object.hasOwn(service.api, method), method);
                const operation: unknown = Reflect.get(service.api, method);
                assert(typeof operation === "function", method);
                return Reflect.apply(operation, service.api, args);
              },
            );
            await page.exposeFunction("linkReadStarted", () => reading);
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

            const lines = editor.locator(".view-line");
            const widget = page.locator(".suggest-widget.visible");
            const select = (name: string) =>
              widget
                .locator(".monaco-list-row")
                .filter({ hasText: name })
                .first();
            async function placeCaret(line: string, amount: number) {
              const index = source
                .split("\n")
                .findIndex((text) => text.includes(line));
              assert(index >= 0);
              await page.keyboard.press("Control+Home");
              for (let row = 0; row < index; row++)
                await page.keyboard.press("ArrowDown");
              await page.keyboard.press("Home");
              await lines.filter({ hasText: line }).waitFor();
              for (let i = 0; i < amount; i++)
                await page.keyboard.press("ArrowRight");
            }
            async function suggest(line: string, amount: number) {
              await placeCaret(line, amount);
              await page.keyboard.press("Control+Space");
            }
            const snap = async (name: string) => {
              if (screenshots)
                await page.screenshot({
                  path: screenshots + "-" + locale + "-" + name + ".png",
                });
            };
            try {
              await lines.first().locator("span span").first().click();
              await suggest("参照", 7);
              await select("guide.md").waitFor();
              await snap("path");
              await page.keyboard.press("Enter");
              await lines
                .filter({ hasText: /\.\.\/guide\.md#準備.*既存/ })
                .waitFor();
              await page.keyboard.press("Control+z");
              await lines.filter({ hasText: /gu\.md#準備.*既存/ }).waitFor();
              await suggest("[次]", "[次](../guide.md#".length);
              await select("準備-1").waitFor();
              await snap("heading");
              await select("準備-1").click();
              await lines
                .filter({ hasText: "[次](../guide.md#準備-1)" })
                .waitFor();
              await page.keyboard.press("Control+End");
              await page.keyboard.press("Enter");
              await page.keyboard.press("Enter");
              await page.keyboard.insertText("## 未保存");
              const currentLink = lines.filter({ hasText: /^\[現在\]\(#\)$/ });
              await currentLink.scrollIntoViewIfNeeded();
              // Monaco moves the caret to the right-click position before opening the menu.
              const linkDestination = await currentLink.evaluate((line) => {
                const text = document
                  .createTreeWalker(line, NodeFilter.SHOW_TEXT)
                  .lastChild();
                if (!text?.textContent?.endsWith(")"))
                  throw new Error("リンクの閉じ括弧が表示されていません。");
                const closingParen = document.createRange();
                closingParen.setStart(text, text.textContent.length - 1);
                closingParen.setEnd(text, text.textContent.length);
                const { x, y, width, height } =
                  closingParen.getBoundingClientRect();
                return { x: x + width / 4, y: y + height / 2 };
              });
              await page.mouse.click(linkDestination.x, linkDestination.y, {
                button: "right",
              });
              // Monaco ignores menu mouse-up events for 100 ms after opening.
              await page
                .getByRole("menuitem", {
                  name:
                    locale === "ja"
                      ? /Markdown のリンク先を補完/
                      : /Complete Markdown link/,
                })
                .click({ delay: 120 });
              await select("未保存").waitFor();
              assert.equal(await select("#hidden").count(), 0);
              await snap("local");
              await page.keyboard.press("Escape");
              await widget.waitFor({ state: "hidden" });
              await lines.filter({ hasText: "[現在](#)" }).waitFor();
              if (locale === "ja") {
                await suggest("[現在]", "[現在](#".length);
                await select("未保存").waitFor();
                const cdp = await page.context().newCDPSession(page);
                await cdp.send("Input.imeSetComposition", {
                  text: "に",
                  selectionStart: 1,
                  selectionEnd: 1,
                });
                await editor
                  .and(page.locator('[data-editor-composing="true"]'))
                  .waitFor();
                await widget.waitFor({ state: "hidden" });
                await cdp.send("Input.imeSetComposition", {
                  text: "",
                  selectionStart: 0,
                  selectionEnd: 0,
                });
                await lines.filter({ hasText: "[現在](#)" }).waitFor();
                await cdp.detach();
              }
              hold = true;
              await suggest("[次]", "[次](../guide.md#".length);
              await page.waitForFunction(() =>
                Reflect.get(window, "linkReadStarted")(),
              );
              await page.keyboard.press("Escape");
              proceed.resolve();
              await assert.rejects(
                select("準備-1").waitFor({ timeout: 500 }),
                { name: "TimeoutError" },
                "Esc で閉じた候補を読み込み完了後に表示しない",
              );
              await page.keyboard.press("Control+Home");
              await page.keyboard.insertText("本文");
              await lines.filter({ hasText: "本文# Overview" }).waitFor();
              assert.equal(await widget.count(), 0);
              await suggest("参照", 6);
              await select("guide.md").waitFor();
              await page.keyboard.press("ArrowRight");
              await widget.waitFor({ state: "hidden" });
              await page.keyboard.press("Control+Space");
              await select("guide.md").waitFor();
              await page.keyboard.type("zz");
              await widget.waitFor({ state: "hidden" });
              await page.keyboard.press("Tab");
              await lines
                .filter({ hasText: /guzz\s*\.md#準備.*既存/ })
                .waitFor();
              assert.deepEqual(pageErrors, []);
              assert.deepEqual(remoteRequests, []);
            } catch (error) {
              await snap("failed");
              throw error;
            }
          } finally {
            proceed.resolve();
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
