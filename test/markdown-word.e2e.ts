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
import type { Browser, Locator, Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const fileName = "作業メモ.markdown";
const exportName = "作業メモ.docx";
const savedMarkdown = "# 保存済みの原稿\n";
const draftHeading = "未保存の作業メモ / Review notes";
const draftMarkdown = [
  `# ${draftHeading}`,
  "",
  "<!-- 共有前の注記 -->",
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
].join("\n");
const screenshots = process.env.GROVE_WORD_SCREENSHOTS;

async function screenshot(page: Page, name: string) {
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-${name}.png` });
}

async function assertFocused(control: Locator) {
  assert(
    await control.evaluate((element) => document.activeElement === element),
  );
}

void test("未保存の Markdown を Word に書き出し、元のファイルを保持する", async (testContext) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-word-"));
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
    const originalHead = git(repo, "rev-parse", "HEAD");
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
      const title = japanese ? "Word に書き出す" : "Export to Word";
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
        await page.keyboard.insertText("Word");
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
      assert.equal(git(worktree, "rev-parse", "HEAD"), originalHead);
    }

    const documentXml = execFileSync(
      "unzip",
      ["-p", exportPath, "word/document.xml"],
      { encoding: "utf8" },
    );
    const relationships = execFileSync("unzip", ["-p", exportPath, "*.rels"], {
      encoding: "utf8",
    });
    const heading = documentXml.match(
      /<w:p><w:pPr><w:pStyle w:val="Heading1"\s*\/>.*?<\/w:p>/s,
    );
    assert(heading?.[0].includes(draftHeading));
    assert(!documentXml.includes("保存済みの原稿"));
    const table = documentXml.match(/<w:tbl>.*?<\/w:tbl>/s);
    assert(table);
    assert.match(table[0], /<w:t[^>]*>担当<\/w:t>.*<w:t[^>]*>件数<\/w:t>/s);
    assert.match(table[0], /<w:t[^>]*>確認係<\/w:t>.*<w:t[^>]*>12<\/w:t>/s);
    const checkboxValues = Array.from(
      documentXml.matchAll(
        /<w14:checkbox>.*?<w14:checked w14:val="([01])"\s*\/>.*?<\/w14:checkbox>/gs,
      ),
      (checkbox) => checkbox[1],
    );
    assert.deepEqual(checkboxValues, ["1", "0"]);
    assert.doesNotMatch(documentXml, /共有前の注記/);
    assert.match(documentXml, /内容を確認/);
    assert.match(documentXml, /原稿を共有/);
    assert.match(documentXml, /手順書/);
    assert.match(documentXml, /作業画面/);
    assert.doesNotMatch(relationships, /TargetMode\s*=\s*["']External["']/i);
  }
  assert.deepEqual(remoteRequests, []);
  assert.deepEqual(errors, []);
});
