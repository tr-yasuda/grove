import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "intake.md";
const sample =
  '// 入力を確認\nconst title = "<b>例😀</b>";  \nconst count = 42;\n';
const htmlJson =
  '<script type="application/json">{/* 注記\n  "hidden": 31\n*/ "visible": 56}</script>\n';
const css = ".box { margin: 12px; color: #fff; }\n";
const phpProse = "It's ready.\n<?php echo 96; ?>\n";
const phpAttribute =
  'Hello <a href="<?php echo "value"; echo 87; ?>">link</a>\n';
const original =
  "# 変換の例\n\n~~~js\n" +
  sample +
  "~~~\n\n~~~python\nprint(123)\n~~~\n\n~~~unknown\nplain\n~~~\n\n~~~html\n" +
  htmlJson +
  '~~~\n\n~~~php\necho "<?php";\n~~~\n\n~~~php\n' +
  phpProse +
  "~~~\n\n~~~php\n" +
  phpAttribute +
  "~~~\n\n~~~css\n" +
  css +
  "~~~\n";
const screenshots = process.env.GROVE_CODE_COLOR_SCREENSHOTS;

void test("コード例を色分けしても原稿とコピー内容を保つ", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-code-colors-"));
  resources.defer(() => rm(scratch, { recursive: true, force: true }));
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
  resources.defer(async () => {
    await service.shutdown();
    service.store.db.close();
  });
  const session = await service.api.create(repo, "手順書");
  const browser = await launchChromium();
  resources.defer(() => browser.close());
  for (const { locale, width } of [
    { locale: "ja", width: 1280 },
    { locale: "en", width: 390 },
  ]) {
    await context.test(
      `${locale}、幅 ${width}px でコード例をプレビューし本文へ戻る`,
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
          await page
            .context()
            .grantPermissions(["clipboard-read", "clipboard-write"]);
          await editor.locator(".view-line").first().click();
          const actions = page.getByRole("button", {
            name: label("このファイルの操作", "Actions for this file"),
            exact: true,
          });
          await actions.click();
          await page
            .getByRole("button", {
              name: label("プレビュー", "Preview"),
              exact: true,
            })
            .click();
          if (
            await page
              .getByRole("searchbox", {
                name: label("ファイルの操作を検索", "Search file actions"),
              })
              .isVisible()
          )
            await actions.click();
          const code = page.locator(".document-preview pre code");
          await code.first().waitFor();
          await page.waitForFunction(() =>
            [...(CSS.highlights.get("grove-code-number") ?? [])].some((range) =>
              range.startContainer.textContent?.includes("print(123)"),
            ),
          );
          await page.waitForFunction(() =>
            [...(CSS.highlights.get("grove-code-keyword") ?? [])].some(
              (range) => range.startContainer.textContent?.includes("echo 87"),
            ),
          );
          await page.waitForFunction(() =>
            [...(CSS.highlights.get("grove-code-number") ?? [])].some((range) =>
              range.startContainer.textContent?.includes("margin: 12px"),
            ),
          );
          assert.deepEqual(await code.allTextContents(), [
            sample,
            "print(123)\n",
            "plain\n",
            htmlJson,
            'echo "<?php";\n',
            phpProse,
            phpAttribute,
            css,
          ]);
          const ranges = await page.evaluate(() => {
            const result: string[] = [];
            for (const [name, highlight] of CSS.highlights) {
              if (!name.startsWith("grove-code-")) continue;
              for (const range of highlight)
                result.push(
                  name +
                    " " +
                    range.startContainer.textContent?.slice(
                      range.startOffset,
                      range.endOffset,
                    ),
                );
            }
            return result;
          });
          for (const expected of [
            "keyword const",
            "keyword echo",
            'string "value"',
            "number 87",
            "number 96",
            "number 12",
            "number px",
            "number #fff",
            "number 42",
            'comment   "hidden": 31',
            "number 56",
            "comment // 入力を確認",
            "number 123",
          ])
            assert.ok(
              ranges.includes("grove-code-" + expected),
              JSON.stringify(ranges),
            );
          if (screenshots) {
            await page.screenshot({
              path: screenshots + "-" + locale + ".png",
            });
            await code.last().scrollIntoViewIfNeeded();
            await page.screenshot({
              path: screenshots + "-php-" + locale + ".png",
            });
            await code.first().scrollIntoViewIfNeeded();
          }
          await code.first().evaluate((element) => {
            const text = element.firstChild!;
            getSelection()!.setBaseAndExtent(
              text,
              text.textContent!.length,
              text,
              0,
            );
          });
          await page.keyboard.press("Control+c");
          await page.waitForFunction(
            async (expected) =>
              (await navigator.clipboard.readText()) === expected,
            sample,
          );
          await editor.locator(".view-line").nth(2).click();
          await page.keyboard.press("Control+a");
          await page.keyboard.insertText("~~~js\nconst n = 875;\n~~~");
          await page.waitForFunction(() =>
            [...(CSS.highlights.get("grove-code-number") ?? [])].some((range) =>
              range.startContainer.textContent?.includes("875"),
            ),
          );
          assert.equal(
            await page.evaluate(
              () => CSS.highlights.get("grove-code-comment")?.size ?? 0,
            ),
            0,
          );
          await page.keyboard.press("Control+a");
          await page.keyboard.insertText("# 完了");
          await page
            .locator(".document-preview h1")
            .filter({ hasText: "完了" })
            .waitFor();
          assert.equal(
            await page.evaluate(
              () =>
                [...CSS.highlights.keys()].filter((name) =>
                  name.startsWith("grove-code-"),
                ).length,
            ),
            0,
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
});
