import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compilerAvailable = jdkCompilerAvailable();
const javaPath = "demo/src/main/java/Example.java";
const bundlePath = "demo/src/main/resources/labels.properties";
const frenchPath = "demo/src/main/resources/labels_fr.properties";
const literal = '"Welcome"';
const source = `import java.util.ResourceBundle;
import java.lang.System;
class Example {
  private static final ResourceBundle LABELS = ResourceBundle.getBundle("labels");
  void display() {
    System.out.println(${literal});
  }
}
`;
const properties = "# Labels\nold=before\\";
const french = "old=précédent\n";

async function selectLiteral(page: Page) {
  await page
    .locator('.gc-file-host[aria-busy="false"] .view-line')
    .filter({ hasText: "System.out.println" })
    .click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  for (const _char of literal) await page.keyboard.press("Shift+ArrowLeft");
}

test(
  "編集画面で Java と翻訳の差分を確認し、変更や復元を明示して適用する",
  {
    skip: !compilerAvailable && process.env.GITHUB_ACTIONS !== "true",
    timeout: 65_000,
  },
  async () => {
    assert(compilerAvailable, "JDK 17 以降が必要です。");
    const scratch = await mkdtemp(join(tmpdir(), "grove-externalize-"));
    const originalWorktrees = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    try {
      const repo = join(scratch, "repo");
      for (const [path, text] of [
        [javaPath, source],
        [bundlePath, properties],
        [frenchPath, french],
      ]) {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(join(repo, path), text);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      await using browser = await launchChromium();
      const errors: string[] = [];
      for (const locale of ["ja", "en"] as const) {
        const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const labelExternalize = label(
          "文字列を翻訳へ移す",
          "Externalize string",
        );
        const session = await service.api.create(repo, labelExternalize);
        const read = (path: string) =>
          readFile(join(session.cwd, path), "utf8");
        const page = await browser.newPage({
          viewport:
            locale === "ja"
              ? { width: 1280, height: 820 }
              : { width: 650, height: 810 },
        });
        page.setDefaultTimeout(8_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(
              {
                ...service.api,
                choose: async () => undefined,
                flushDraftStorage: () => {},
                reloadRenderer: async () => {},
                setDialogLanguage: () => {},
                pluginCatalog: async () => "",
                terminal: async () => {},
                input: () => {},
                terminalDrained: () => {},
              },
              method,
              args,
            ),
        );
        await page.addInitScript(
          ({ current, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(current));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { current: session.id, path: javaPath, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const dialog = page.getByRole("dialog", { name: labelExternalize });
        const launch = page.getByRole("button", {
          name: labelExternalize,
          exact: true,
        });
        const key = dialog.getByRole("textbox", {
          name: label("新しい翻訳キー", "New translation key"),
        });
        const preview = dialog.getByRole("button", {
          name: label("差分を確認", "Preview changes"),
        });
        const apply = dialog.getByRole("button", {
          name: label("翻訳へ移す", "Externalize"),
          exact: true,
        });
        const selectedKey = "screen.title";
        const screenshot = async (state: string) => {
          const directory = process.env.GROVE_JAVA_EXTERNALIZE_SCREENSHOTS;
          if (directory)
            await page.screenshot({
              path: join(directory, `externalize-${locale}-${state}.png`),
            });
        };

        await selectLiteral(page);
        const actions = page.getByRole("button", {
          name: label("このファイルの操作", "Actions for this file"),
          exact: true,
        });
        await actions.click();
        const query = page.getByRole("searchbox", {
          name: label("ファイルの操作を検索", "Search file actions"),
        });
        await query.fill(label("Externalize string", "文字列を翻訳へ移す"));
        await launch.waitFor();
        await screenshot("actions");
        await launch.click();
        assert(
          await key.evaluate((element) => document.activeElement === element),
        );
        await key.fill(selectedKey);
        const shadowingClass = join(
          session.cwd,
          "demo/src/main/java/labels.java",
        );
        await writeFile(
          shadowingClass,
          `public class labels extends java.util.ListResourceBundle {
  protected Object[][] getContents() { return new Object[][] {{"old", "class"}}; }
}`,
          { flag: "wx" },
        );
        await preview.click();
        await dialog
          .getByRole("alert")
          .filter({
            hasText: label(
              "同じ名前のバンドルクラス",
              "A bundle class with the same name",
            ),
          })
          .waitFor();
        assert.equal(await key.inputValue(), selectedKey);
        assert.equal(await read(bundlePath), properties);
        assert.equal(await read(javaPath), source);
        await screenshot("bundle-class");
        await rm(shadowingClass);
        await preview.click();
        await apply.waitFor();
        await dialog
          .getByRole("heading", { name: javaPath, exact: true })
          .waitFor();
        await dialog
          .getByRole("heading", { name: bundlePath, exact: true })
          .waitFor();
        await dialog
          .getByText("screen.title=Welcome", { exact: true })
          .waitFor();
        await dialog
          .getByText(
            'System.out.println(LABELS.getString("screen.title").intern());',
            { exact: true },
          )
          .waitFor();
        assert.equal(await read(javaPath), source);
        assert.equal(await read(bundlePath), properties);
        await screenshot("preview");

        if (locale === "en") {
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          assert(
            await launch.evaluate(
              (element) => document.activeElement === element,
            ),
          );
          assert.equal(await read(javaPath), source);
          await selectLiteral(page);
          await launch.click();
          await key.fill(selectedKey);
          await preview.click();
          await apply.waitFor();
          await writeFile(
            join(session.cwd, frenchPath),
            french + "screen.title=Bonjour\n",
          );
          await apply.click();
          await dialog
            .getByRole("alert")
            .getByText(/Saved files changed/)
            .waitFor();
          await screenshot("stale");
          assert.equal(await read(javaPath), source);
          assert.equal(await read(bundlePath), properties);
          await writeFile(join(session.cwd, frenchPath), french);
          await preview.click();
          await apply.waitFor();
        }
        await apply.click();
        await dialog.waitFor({ state: "hidden" });
        await page
          .locator('.gc-file-host[aria-busy="false"] .view-line')
          .filter({ hasText: 'LABELS.getString("screen.title").intern()' })
          .waitFor();
        assert.equal(
          await read(javaPath),
          source.replace(literal, 'LABELS.getString("screen.title").intern()'),
        );
        assert.equal(
          await read(bundlePath),
          "# Labels\nscreen.title=Welcome\nold=before\\",
        );
        assert.equal(await read(frenchPath), french);

        await page.getByTestId("prompt").focus();
        await page.keyboard.press("Shift");
        await page.keyboard.press("Shift");
        const search = label("作業ツリー内を検索", "Find in worktree");
        await page.getByRole("button", { name: search, exact: true }).click();
        const searchDialog = page.getByRole("dialog", { name: search });
        await searchDialog
          .getByRole("button", {
            name: label("置換対象を選ぶ", "Select replacements"),
          })
          .click();
        await searchDialog
          .getByText(
            label(
              `先に ${javaPath} を復元してください。`,
              `Restore ${javaPath} first.`,
            ),
            { exact: true },
          )
          .waitFor();
        await screenshot("restore");
        for (const path of [javaPath, bundlePath]) {
          await searchDialog
            .getByRole("button", {
              name: label(`${path} を元に戻す`, `Restore ${path}`),
              exact: true,
            })
            .click();
          await searchDialog
            .getByRole("button", { name: label("復元を適用", "Apply restore") })
            .click();
        }
        await searchDialog
          .getByText(label("復元済み", "Restored"), { exact: true })
          .last()
          .waitFor();
        assert.equal(await read(javaPath), source);
        assert.equal(await read(bundlePath), properties);
        await page.close();
      }
      assert.deepEqual(errors, []);
    } finally {
      await service.shutdown();
      service.store.db.close();
      if (originalWorktrees === undefined) delete process.env.ADE_WORKTREES;
      else process.env.ADE_WORKTREES = originalWorktrees;
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
