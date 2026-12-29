import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const compilerAvailable = jdkCompilerAvailable();
const javaPath = "web/src/main/java/example/Messages.java";
const bundlePath = "web/src/main/resources/example/labels.properties";
const frenchPath = "web/src/main/resources/example/labels_fr.properties";
const frenchBefore = "intro=Fin\\";
const keyTemplate = "title\\t\\:\\ key=";
const source = `import java.util.ResourceBundle;
class Messages {
  private static final ResourceBundle LABELS = ResourceBundle.getBundle("example.labels");
  String title() {
    return LABELS.getString("title\\t: key");
  }
}
`;
const screenshots = process.env.GROVE_JAVA_BUNDLE_SCREENSHOTS;

async function placeCursor(page: Page) {
  const line = page
    .locator('.gc-file-host[aria-busy="false"] .view-line')
    .filter({ hasText: "getString" });
  await line.click();
  await page.keyboard.press("End");
  for (let index = 0; index < 5; index++)
    await page.keyboard.press("ArrowLeft");
}

test(
  "Java のキー参照から同じモジュールの訳を補って再確認し、変更された定義への移動を止める",
  {
    skip: !compilerAvailable && process.env.GITHUB_ACTIONS !== "true",
    timeout: 65_000,
  },
  async () => {
    assert(compilerAvailable, "JDK 17 以降が必要です。");
    const scratch = await mkdtemp(join(tmpdir(), "grove-java-bundles-"));
    const originalWorktrees = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    try {
      const repo = join(scratch, "repo");
      for (const [path, text] of [
        [javaPath, source],
        [bundlePath, `# Base\n${keyTemplate}Welcome\n`],
        [frenchPath, frenchBefore],
        ["web/src/main/resources/example/labels_de.properties", keyTemplate],
        [
          "web/src/main/resources/example/labels_es.properties",
          Buffer.from("intro=Español", "latin1"),
        ],
        ["web/src/main/resources/example/labels_he.properties", "other=Modern"],
        ["web/src/main/resources/example/labels_iw.properties", "other=Legacy"],
        [
          "service/src/main/resources/example/labels.properties",
          `${keyTemplate}Other module\n`,
        ],
        [
          "web/src/test/resources/example/labels.properties",
          `${keyTemplate}Test source set\n`,
        ],
      ] as const) {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(join(repo, path), text);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.api.create(repo, "Java の翻訳を補う");
      const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
        ...service.api,
        choose: async () => undefined,
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "",
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      };
      await using browser = await launchChromium();
      const pageErrors: string[] = [];
      async function openJava(locale: "ja" | "en") {
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1180 : 660, height: 810 },
        });
        page.setDefaultTimeout(8_000);
        page.on("pageerror", (error) => pageErrors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, method, args),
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
        await placeCursor(page);
        return page;
      }

      const english = await openJava("en");
      await english
        .getByRole("button", {
          name: "Actions for this file",
          exact: true,
        })
        .click();
      const englishActionSearch = english.getByRole("searchbox", {
        name: "Search file actions",
      });
      await englishActionSearch.fill("翻訳の定義を探す");
      const englishFind = english.getByRole("button", {
        name: "Find translation definitions",
        exact: true,
      });
      if (screenshots)
        await english.screenshot({ path: `${screenshots}-en-actions.png` });
      await englishFind.press("Enter");
      const englishDialog = english.getByRole("dialog", {
        name: "Translation comparison",
      });
      const englishLocale = englishDialog.getByRole("combobox", {
        name: "Locale",
      });
      await englishLocale.selectOption("es");
      await englishDialog.getByText(/This file uses ISO-8859-1/).waitFor();
      assert.equal(
        await englishDialog
          .getByRole("button", {
            name: "Open labels_es.properties",
            exact: true,
          })
          .count(),
        0,
      );
      await englishLocale.selectOption("iw");
      await englishDialog
        .getByText(/Candidate order selects .*labels_he.properties first/)
        .waitFor();
      assert.equal(
        await englishDialog
          .getByRole("textbox", { name: "Key to add" })
          .count(),
        0,
      );
      await englishLocale.selectOption("fr");
      await englishDialog
        .getByText("Missing translation · uses base text", { exact: true })
        .waitFor();
      await englishDialog
        .getByRole("button", { name: "Open labels_fr.properties", exact: true })
        .waitFor();
      if (screenshots)
        await english.screenshot({ path: `${screenshots}-en.png` });
      await english.keyboard.press("Escape");
      await englishDialog.waitFor({ state: "hidden" });
      assert(
        await englishFind.evaluate(
          (button) => document.activeElement === button,
        ),
      );
      assert.equal(await englishActionSearch.inputValue(), "翻訳の定義を探す");
      await english.close();

      const page = await openJava("ja");
      const lines = page.locator('.gc-file-host[aria-busy="false"] .view-line');
      const find = page.getByRole("button", {
        name: "翻訳の定義を探す",
        exact: true,
      });
      const dialog = page.getByRole("dialog", {
        name: "翻訳差分",
        exact: true,
      });
      const locale = dialog.getByRole("combobox", { name: "ロケール" });
      await page.keyboard.insertText(" ");
      await page
        .getByRole("button", {
          name: "このファイルの操作",
          exact: true,
        })
        .click();
      const japaneseActionSearch = page.getByRole("searchbox", {
        name: "ファイルの操作を検索",
      });
      await japaneseActionSearch.fill("Find translation definitions");
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-ja-actions.png` });
      await find.press("Enter");
      await page
        .getByRole("status")
        .filter({ hasText: "Java ファイルを保存してから探してください。" })
        .waitFor();
      await page.keyboard.press("Escape");
      await lines.filter({ hasText: "getString" }).click();
      await page.keyboard.press("Control+z");
      assert.equal(await readFile(join(session.cwd, javaPath), "utf8"), source);

      await placeCursor(page);
      await find.click();
      await dialog.getByText("Welcome", { exact: true }).waitFor();
      await dialog.getByText("空値", { exact: true }).waitFor();
      const template = dialog.getByRole("textbox", { name: "追記するキー" });
      assert.equal(await template.count(), 0);
      assert.equal(await dialog.getByText("Other module").count(), 0);
      assert.equal(await dialog.getByText("Test source set").count(), 0);
      await locale.selectOption("fr");
      await dialog.getByText("訳なし・基準文を使用", { exact: true }).waitFor();
      assert.equal(await template.inputValue(), keyTemplate);
      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      await dialog
        .getByRole("button", { name: "キーをコピー", exact: true })
        .click();
      await dialog
        .getByText("キーをコピーしました。", { exact: true })
        .waitFor();
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        keyTemplate,
      );
      if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });

      const openFrench = dialog.getByRole("button", {
        name: "labels_fr.properties を開く",
        exact: true,
      });
      const target = join(session.cwd, frenchPath);
      await writeFile(target, "intro=Externe");
      await openFrench.click();
      await dialog.getByRole("alert").waitFor();
      await writeFile(target, frenchBefore);
      await dialog
        .getByRole("button", { name: "再読み込み", exact: true })
        .click();
      await openFrench.click();
      await dialog.waitFor({ state: "hidden" });
      await lines.filter({ hasText: frenchBefore }).waitFor();
      await page
        .locator('.gc-file-host[aria-busy="false"] :focus')
        .first()
        .waitFor({ state: "attached" });
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText("\n\n");
      await page.keyboard.press("Control+v");
      await page.keyboard.insertText("Bienvenue");
      await lines.filter({ hasText: "Bienvenue" }).waitFor();
      assert.equal(await readFile(target, "utf8"), frenchBefore);
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.getByText("保存済み", { exact: true }).waitFor();
      assert.equal(
        await readFile(target, "utf8"),
        frenchBefore + "\n\n" + keyTemplate + "Bienvenue",
      );
      assert.equal(
        await readFile(join(repo, frenchPath), "utf8"),
        frenchBefore,
      );

      await page.reload();
      await placeCursor(page);
      await find.click();
      await locale.selectOption("fr");
      await dialog.getByText("明示定義", { exact: true }).waitFor();
      await dialog.getByText("Bienvenue", { exact: true }).waitFor();
      assert.equal(await template.count(), 0);
      const openDefinition = dialog.getByRole("button", {
        name: "labels_fr.properties · 3 行",
      });
      await writeFile(
        join(session.cwd, javaPath),
        source.replace("title\\t: key", "other"),
      );
      await openDefinition.click();
      await dialog.getByRole("alert").waitFor();
      await dialog
        .getByRole("button", { name: "再読み込み", exact: true })
        .click();
      await dialog
        .getByText(/変更を再読み込みし、Java のキーから探し直してください/)
        .waitFor();
      await page.close();
      assert.deepEqual(pageErrors, []);
    } finally {
      try {
        await service.shutdown();
      } finally {
        service.store.db.close();
        if (originalWorktrees === undefined) delete process.env.ADE_WORKTREES;
        else process.env.ADE_WORKTREES = originalWorktrees;
        await rm(scratch, { recursive: true, force: true });
      }
    }
  },
);
