import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { Browser, Locator, Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const fileName = "作業メモ.markdown";
const exportName = "作業メモ.html";
const savedMarkdown = "# 保存済みの原稿\n";
const draftHeading = "未保存の作業メモ / Review notes";
const mermaidSource = "flowchart LR\n  Intake[受付] --> Review[確認]";
const longLine = "review_notes_".repeat(9);
const draftMarkdown = [
  `# ${draftHeading}`,
  "",
  "共有前の注記",
  "",
  "レビューの **手順** を共有します。",
  "",
  "- [x] 内容を確認",
  "- [ ] 原稿を共有",
  "",
  "| 担当 | 件数 |",
  "| :--- | ---: |",
  "| 確認係 | 12 |",
  "",
  "[手順書](https://example.invalid/guide) と ![作業画面](https://example.invalid/screenshot.png)",
  "",
  "```mermaid",
  mermaidSource,
  "```",
  "",
  "```text",
  longLine,
  "```",
].join("\n");
const screenshots = process.env.GROVE_HTML_SCREENSHOTS;

async function screenshot(page: Page, name: string) {
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-${name}.png` });
}

async function assertFocused(control: Locator) {
  assert(
    await control.evaluate((element) => document.activeElement === element),
  );
}

void test("未保存の Markdown のタスクをプレビューと書き出した HTML で確認する", async (testContext) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-html-"));
  const resources: { browser?: Browser; service?: Service } = {};
  testContext.after(async () => {
    await resources.browser?.close();
    await resources.service?.shutdown();
    resources.service?.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  });
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  await mkdir(repo);
  await writeFile(join(repo, fileName), savedMarkdown);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(repo, "init", "-q");
  git(repo, "add", fileName);
  git(repo, ...testGitIdentity, "commit", "-qm", "Initial");
  const grove = new Service(join(scratch, "profile.sqlite"), () => {});
  resources.service = grove;
  const browser = await launchChromium();
  resources.browser = browser;

  const errors: string[] = [];
  const remoteRequests: string[] = [];
  const document = new URL("../dist/index.html", import.meta.url).href;

  async function watch(page: Page) {
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:/, async (route) => {
      remoteRequests.push(route.request().url());
      await route.abort();
    });
  }

  for (const locale of ["ja", "en"] as const) {
    const japanese = locale === "ja";
    const output = join(scratch, `shared-${locale}`);
    const exportPath = join(output, exportName);
    await mkdir(output);
    const session = await grove.api.create(
      repo,
      japanese ? "Markdown の共有" : "Share Markdown",
    );
    const page = await browser.newPage({
      viewport: { width: japanese ? 1280 : 460, height: 740 },
    });
    await watch(page);
    const downloads: string[] = [];
    page.on("download", (download) =>
      downloads.push(download.suggestedFilename()),
    );
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        assert(Object.hasOwn(grove.api, method), method);
        const operation: unknown = Reflect.get(grove.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, grove.api, args);
      },
    );
    await page.addInitScript(
      ({ id, locale, fileName }) => {
        if (window !== window.top) return;
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(fileName));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, locale, fileName },
    );

    try {
      await page.goto(document);
      const editor = page.locator('.gc-file-host[aria-busy="false"]');
      await editor.getByText("# 保存済みの原稿", { exact: true }).click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(draftMarkdown);
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Control+/");
      const note = editor
        .locator(".view-line")
        .filter({ hasText: /<!--\s*共有前の注記\s*-->/ });
      await note.waitFor();
      const modified = page
        .locator(".gc-file-save-status")
        .getByText(japanese ? /^未保存/ : /^Modified/);
      await modified.waitFor();
      const actions = page.getByRole("button", {
        name: japanese ? "このファイルの操作" : "Actions for this file",
        exact: true,
      });
      const search = page.getByRole("searchbox", {
        name: japanese ? "ファイルの操作を検索" : "Search file actions",
        exact: true,
      });
      const title = japanese ? "HTML に書き出す" : "Export to HTML";
      const exportAction = page.getByRole("button", {
        name: title,
        exact: true,
      });
      const dialog = page.getByRole("dialog", { name: title });
      const downloadButton = dialog.getByRole("button", {
        name: japanese ? "ダウンロード" : "Download",
      });

      async function openExport() {
        await actions.press("Enter");
        await assertFocused(search);
        await page.keyboard.insertText("HTML");
        await exportAction.waitFor();
        await page.keyboard.press("Tab");
        await assertFocused(exportAction);
        await page.keyboard.press("Enter");
        await dialog.getByText(exportName, { exact: true }).waitFor();
        await assertFocused(downloadButton);
      }

      await openExport();
      await screenshot(page, `${locale}-dialog`);
      if (japanese) {
        const cancel = dialog.getByRole("button", { name: "キャンセル" });
        await page.keyboard.press("Shift+Tab");
        await assertFocused(cancel);
        await page.keyboard.press("Enter");
      } else {
        await page.keyboard.press("Escape");
      }
      await dialog.waitFor({ state: "hidden" });
      await assertFocused(actions);
      assert.deepEqual(downloads, []);
      assert.deepEqual(await readdir(output), []);
      assert(await modified.isVisible());
      await openExport();

      if (japanese) {
        await page.evaluate(() => {
          const create = URL.createObjectURL;
          URL.createObjectURL = (data) => {
            if (data instanceof Blob && data.type.startsWith("text/html")) {
              URL.createObjectURL = create;
              throw Error("HTML の準備失敗");
            }
            return create.call(URL, data);
          };
        });
        await page.keyboard.press("Enter");
        await dialog
          .getByRole("alert")
          .filter({ hasText: "HTML を準備できませんでした。" })
          .waitFor();
        await assertFocused(downloadButton);
        assert.deepEqual(downloads, []);
      }
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.keyboard.press("Enter"),
      ]);
      assert.equal(download.suggestedFilename(), exportName);
      await download.saveAs(exportPath);
      assert.equal(await download.failure(), null);
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(downloads, [exportName]);
      await assertFocused(actions);
      assert(await modified.isVisible());
      await page
        .getByRole("button", {
          name: japanese ? "プレビュー" : "Preview",
          exact: true,
        })
        .press("Enter");
      const preview = page.getByRole("region", {
        name: japanese ? "Markdown プレビュー" : "Markdown preview",
      });
      const checked = japanese ? "完了" : "Completed";
      const unchecked = japanese ? "未完了" : "Incomplete";
      const tasks = preview.getByRole("listitem");
      const review = tasks.filter({ hasText: "内容を確認" });
      const share = tasks.filter({ hasText: "原稿を共有" });
      async function verifyTasks(shared: boolean) {
        const state = share.getByRole("img", {
          name: shared ? checked : unchecked,
          exact: true,
        });
        await state.scrollIntoViewIfNeeded();
        assert.equal(await state.innerText(), shared ? "☑" : "☐");
        assert.equal(
          await review
            .getByRole("img", { name: checked, exact: true })
            .innerText(),
          "☑",
        );
      }
      await verifyTasks(false);
      assert.doesNotMatch(await preview.innerText(), /共有前の注記/);
      await screenshot(page, `${locale}-tasks`);
      await editor.locator(".editor-scrollable").click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Control+/");
      await preview.getByText("共有前の注記", { exact: true }).waitFor();
      await page.keyboard.press("Control+z");
      await note.waitFor();
      await preview
        .getByText("共有前の注記", { exact: true })
        .waitFor({ state: "detached" });
      await editor.locator(".editor-scrollable").click();
      await page.keyboard.press("Control+Home");
      await editor
        .locator(".view-line")
        .filter({ hasText: "原稿を共有" })
        .click();
      await page.keyboard.press("Home");
      for (let index = 0; index < "- [".length; index++)
        await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Shift+ArrowRight");
      await page.keyboard.press("x");
      await verifyTasks(true);
      await page.keyboard.press("Control+z");
      await verifyTasks(false);
    } catch (error) {
      await screenshot(page, `${locale}-error`).catch(() => {});
      throw error;
    } finally {
      await page.close();
    }

    assert.deepEqual(await readdir(output), [exportName]);
    for (const worktree of [repo, session.cwd]) {
      assert.equal(
        await readFile(join(worktree, fileName), "utf8"),
        savedMarkdown,
      );
      assert.equal(git(worktree, "status", "--porcelain"), "");
    }

    const exported = await browser.newPage({
      viewport: { width: japanese ? 1000 : 360, height: 800 },
    });
    try {
      await watch(exported);
      assert.doesNotMatch(await readFile(exportPath, "utf8"), /共有前の注記/);
      await exported.goto(pathToFileURL(exportPath).href);
      assert.equal(await exported.locator("html").getAttribute("lang"), locale);
      await exported
        .getByRole("heading", { name: draftHeading, exact: true })
        .waitFor();
      assert(await exported.getByText("手順書 と 作業画面").isVisible());
      assert.equal(
        await exported.getByRole("cell", { name: "12" }).innerText(),
        "12",
      );
      const checkboxes = exported.getByRole("checkbox");
      assert.equal(await checkboxes.count(), 2);
      assert(await checkboxes.nth(0).isChecked());
      assert(!(await checkboxes.nth(1).isChecked()));
      assert.equal(
        await exported.locator("pre code").first().textContent(),
        mermaidSource + "\n",
      );
      assert.equal(
        await exported.locator("a, img, svg, iframe, script").count(),
        0,
      );
      assert(
        await exported
          .locator("html")
          .evaluate((html) => html.scrollWidth <= html.clientWidth),
      );
      const longCode = exported.locator("pre").last();
      if (!japanese) {
        assert(
          await longCode.evaluate(
            (area) => area.scrollWidth > area.clientWidth,
          ),
        );
      }
      await screenshot(exported, `${locale}-output`);
      await exported.emulateMedia({ media: "print" });
      assert(
        await longCode.evaluate(
          (area) =>
            area.scrollWidth <= area.clientWidth &&
            getComputedStyle(area).whiteSpace === "pre-wrap",
        ),
      );
    } finally {
      await exported.close();
    }
  }
  assert.deepEqual(remoteRequests, []);
  assert.deepEqual(errors, []);
});
