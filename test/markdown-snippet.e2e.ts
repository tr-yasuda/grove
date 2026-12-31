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
const original =
  "手順\n```ts\nconst user = { displayName: 1 };\nuser.dis\nconst x = ;\n```\n~~~js\nconst displaySecret = 2;\n~~~\n";
const screenshots = process.env.GROVE_SNIPPET_SCREENSHOTS;

void test("Markdown のコード例だけを補完し構文エラーに移動する", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-snippet-"));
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
      `${locale}、幅 ${width}px で補完して一度の Undo で戻す`,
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
          const name = label("Markdown のコード例", "Check Markdown snippet");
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
              .fill(label("構文", "syntax"));
            await page.getByRole("button", { name, exact: true }).click();
            await dialog.waitFor();
          };
          await editor
            .locator(".view-line")
            .first()
            .locator("span span")
            .first()
            .click();
          await page.keyboard.press("Control+Home");
          for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
          await page.keyboard.press("End");
          await open();
          const completion = dialog.getByRole("button", {
            name: "displayName",
            exact: true,
          });
          await completion.waitFor();
          assert.equal(await dialog.getByText("displaySecret").count(), 0);
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-${locale}.png` });
          await completion.click();
          await dialog.waitFor({ state: "hidden" });
          const lines = editor.locator(".view-line");
          await lines.filter({ hasText: /^user\.displayName$/ }).waitFor();
          await page.keyboard.press("Control+z");
          await lines.filter({ hasText: /^user\.dis$/ }).waitFor();
          await page.keyboard.press("Control+Home");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Shift+F10");
          // Monaco はメニューを開いた直後の 100 ms はマウスを離しても選択しない。
          await page
            .getByRole("menuitem", { name, exact: true })
            .click({ delay: 120 });
          await dialog
            .getByRole("button", { name: /Expression expected/ })
            .click();
          await page.keyboard.insertText("1;");
          await lines.filter({ hasText: /^const\sx\s=\s1;$/ }).waitFor();
          await page.keyboard.press("Control+z");
          await lines.filter({ hasText: /^const\sx\s=\s;$/ }).waitFor();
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
