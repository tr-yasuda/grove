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
const original = "# 対象外\n\nalpha bravo **charlie** delta\n\n- 手順は残す\n";
const screenshots = process.env.GROVE_FILL_SCREENSHOTS;

void test("カーソル位置の段落だけを折り返して元に戻す", async (context) => {
  const resources = new AsyncDisposableStack();
  context.after(() => resources.disposeAsync());
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-fill-"));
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
      `${locale}、幅 ${width}px で改行を確認して一度の Undo で戻す`,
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
          const name = label(
            "Markdown の段落を折り返す",
            "Fill Markdown paragraph",
          );
          const dialog = page.getByRole("dialog", { name, exact: true });
          const lines = editor.locator(".view-line");
          await lines.first().click();
          await page.keyboard.press("Control+Home");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Shift+F10");
          await page.getByRole("menuitem", { name }).click({ delay: 120 });
          const widthField = dialog.getByRole("spinbutton", {
            name: label("折り返し幅", "Wrap at column"),
          });
          await widthField.fill("12");
          await dialog
            .locator("pre")
            .filter({ hasText: "**charlie** delta" })
            .waitFor();
          assert.equal(
            await dialog.locator("pre").textContent(),
            "alpha bravo\n**charlie**\ndelta",
          );
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + ".png",
            });
          await dialog
            .getByRole("button", { name: label("反映", "Apply") })
            .press("Enter");
          await page.waitForFunction(() =>
            Boolean(document.activeElement?.closest(".gc-file-host")),
          );
          const checkText = async (expected: string) => {
            await page.evaluate(() => navigator.clipboard.writeText(""));
            await page.keyboard.press("Control+a");
            await page.keyboard.press("Control+c");
            await page.waitForFunction(
              async (expected) =>
                (await navigator.clipboard.readText()) === expected,
              expected,
            );
          };
          await checkText(
            original.replace(
              "bravo **charlie** delta",
              "bravo\n**charlie**\ndelta",
            ),
          );
          await page.keyboard.press("Control+z");
          await checkText(original);
          await page.keyboard.press("Control+Home");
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
            .fill(label("折り返す", "Fill paragraph"));
          await page.getByRole("button", { name, exact: true }).click();
          await dialog.getByRole("alert").waitFor();
          assert.equal(
            await dialog
              .getByRole("button", { name: label("反映", "Apply") })
              .isDisabled(),
            true,
          );
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-protected.png",
            });
          await page.keyboard.press("Escape");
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
