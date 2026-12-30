import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "rules.txt";
const other = "other-billing-rules-with-a-long-file-name.txt";
const stagedRule = "staged rule\n" + "Additional rule\n".repeat(24);
const screenshots = process.env.GROVE_FILE_STAGE_SCREENSHOTS;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

async function stage(cwd: string, path: string, content: string) {
  await writeFile(join(cwd, path), content);
  git(cwd, "add", "--", path);
}

async function openSession(
  page: Page,
  service: Service,
  id: string,
  locale: "ja" | "en",
) {
  const handlers = {
    ...service.api,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
    pluginCatalog: async () => "",
    choose: async () => undefined,
  };
  await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, method, args),
  );
  await page.addInitScript(
    ({ id, locale }) => {
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("grove.locale", locale);
      window.grove = {
        invoke: (...args) => window.invoke(...args),
        on: () => () => {},
      };
    },
    { id, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
}

for (const locale of ["ja", "en"] as const) {
  test(`保存済みの版を確かめ、ファイル単位でステージ・解除・復元する（${locale}）`, async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-file-stage-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    const browser = await launchChromium();
    const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
    try {
      await mkdir(repository);
      git(repository, "init", "-qb", "main", "--template=");
      await writeFile(join(repository, path), "base rule\n");
      await writeFile(join(repository, other), "base other rule\n");
      git(repository, "add", "--all");
      git(repository, ...testGitIdentity, "commit", "-qm", "Base rules");
      const session = await service.api.create(repository, "料金の見直し");
      const sibling = await service.api.create(repository, "並行の作業");
      const cwd = session.cwd;
      const head = git(cwd, "rev-parse", "HEAD");
      await stage(cwd, path, stagedRule);
      await writeFile(join(cwd, path), "base rule\n");
      await writeFile(join(cwd, other), "other disk rule\n");
      await stage(repository, path, "original staged rule\n");
      await writeFile(join(repository, path), "original saved edit\n");
      await stage(sibling.cwd, path, "sibling staged rule\n");
      await writeFile(join(sibling.cwd, path), "sibling saved edit\n");

      const page = await browser.newPage({
        viewport: { width: locale === "ja" ? 430 : 600, height: 760 },
      });
      page.setDefaultTimeout(8_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await openSession(page, service, session.id, locale);

      await page
        .getByRole("button", { name: label("ファイル", "Files"), exact: true })
        .click();
      await page.getByTitle(path, { exact: true }).click();
      const editor = page.locator('.gc-file-host[aria-busy="false"]');
      const text = editor.locator(".view-line");
      await text.getByText("base rule", { exact: true }).click();
      await page.keyboard.press("Home");
      await page.keyboard.insertText("browser draft ");
      await text.getByText("browser draft base rule").waitFor();

      const title = label("Git ステージ", "Git staging");
      const open = page.getByRole("button", { name: title, exact: true });
      await open.press("Enter");
      const dialog = page.getByRole("dialog", { name: title });
      const staged = dialog.getByRole("region", {
        name: label("ステージ済み", "Staged"),
        exact: true,
      });
      const unstaged = dialog.getByRole("region", {
        name: label("未ステージ", "Unstaged"),
        exact: true,
      });
      const rule = { name: /rules\.txt/ };
      const diff = dialog.getByRole("region", {
        name: label("インデックスの変更", "Index change"),
      });
      const confirmStage = dialog.getByRole("button", {
        name: label("ステージする", "Stage file"),
        exact: true,
      });
      const confirmUnstage = dialog.getByRole("button", {
        name: label("ステージを解除する", "Unstage file"),
        exact: true,
      });
      const undo = dialog.getByRole("button", {
        name: label("直前の操作を元に戻す", "Undo last operation"),
        exact: true,
      });

      await staged.getByRole("button", rule).waitFor();
      await unstaged.getByRole("button", rule).press("Enter");
      await diff.getByText(/-staged rule/).waitFor();
      assert.match((await diff.textContent()) ?? "", /\+base rule/);
      assert.doesNotMatch((await diff.textContent()) ?? "", /browser draft/);
      assert.equal(git(cwd, "show", `:${path}`), stagedRule);
      await dialog
        .getByText(
          label(
            "保存済みの版は HEAD と同じです。現在ステージされている変更が次のコミットから外れます。",
            "The saved file matches HEAD. This removes the currently staged change from the next commit.",
          ),
        )
        .waitFor();
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `file-stage-${locale}-preview.png`),
        });
      await page.keyboard.press("Tab");
      await page.waitForFunction(
        () => document.activeElement instanceof HTMLPreElement,
      );
      await page.keyboard.press("PageDown");
      await page.waitForFunction(
        () =>
          document.activeElement instanceof HTMLPreElement &&
          document.activeElement.scrollTop > 0,
      );
      await page.keyboard.press("Tab");
      assert(
        await confirmStage.evaluate(
          (button) => button === document.activeElement,
        ),
      );
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `file-stage-${locale}-confirm.png`),
        });
      await page.keyboard.press("Enter");
      await staged
        .getByText(
          label("ステージ済みのファイルはありません。", "No staged files."),
        )
        .waitFor();
      assert.equal(git(cwd, "show", `:${path}`), "base rule\n");
      assert.equal(git(cwd, "show", `:${other}`), "base other rule\n");

      const confirmUndo = dialog.getByRole("button", {
        name: label("元に戻す", "Undo"),
        exact: true,
      });
      await undo.press("Enter");
      await diff.getByText(/\+staged rule/).waitFor();
      assert.equal(git(cwd, "show", `:${path}`), "base rule\n");
      await confirmUndo.press("Enter");
      await staged.getByRole("button", rule).waitFor();
      assert.equal(git(cwd, "show", `:${path}`), stagedRule);
      assert.equal(await undo.count(), 0);

      await staged.getByRole("button", rule).click();
      await diff.getByText(/-staged rule/).waitFor();
      await stage(cwd, path, "terminal staged rule\n");
      await writeFile(join(cwd, path), "base rule\n");
      await confirmUnstage.click();
      await dialog
        .getByRole("alert")
        .filter({
          hasText: label(
            "HEAD、対象ファイル、またはインデックスが変わりました。",
            "HEAD, the file, or the index changed.",
          ),
        })
        .waitFor();
      assert.equal(await confirmUnstage.count(), 0);
      assert.equal(git(cwd, "show", `:${path}`), "terminal staged rule\n");
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `file-stage-${locale}-stale.png`),
        });

      await staged.getByRole("button", rule).click();
      await diff.getByText(/-terminal staged rule/).waitFor();
      await confirmUnstage.click();
      await undo.waitFor();
      const previousOperation = dialog.getByRole("region", {
        name: label("直前の操作", "Last operation"),
      });
      await previousOperation.getByText(path, { exact: true }).waitFor();
      await unstaged.getByRole("button", { name: new RegExp(other) }).click();
      await diff.getByText(/\+other disk rule/).waitFor();
      await dialog
        .getByText(
          label(
            "確定すると、今の復元対象を置き換えます。",
            "Confirming replaces the operation currently available to undo.",
          ),
          { exact: false },
        )
        .waitFor();
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `file-stage-${locale}-replace-undo.png`),
        });
      await confirmStage.click();
      await previousOperation.getByText(other, { exact: true }).waitFor();
      assert.equal(git(cwd, "show", `:${other}`), "other disk rule\n");
      assert.equal(git(cwd, "show", `:${path}`), "base rule\n");

      await stage(cwd, path, "unrelated terminal edit\n");
      await writeFile(join(cwd, path), "base rule\n");
      await undo.click();
      await dialog
        .getByText(
          label(
            "前回の操作後にインデックスが変わりました。",
            "The index changed since the last operation.",
          ),
          { exact: false },
        )
        .waitFor();
      await diff.getByText(/-other disk rule/).waitFor();
      assert.equal(git(cwd, "show", `:${other}`), "other disk rule\n");
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `file-stage-${locale}-undo.png`),
        });
      await stage(cwd, other, "other terminal edit\n");
      await confirmUndo.click();
      await dialog
        .getByRole("alert")
        .filter({
          hasText: label(
            "元に戻せたか確認できませんでした。",
            "Could not confirm the undo.",
          ),
        })
        .waitFor();
      assert.equal(git(cwd, "show", `:${other}`), "other terminal edit\n");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert(
        await open.evaluate((button) => button === document.activeElement),
      );
      await text.getByText("browser draft base rule").waitFor();

      assert.equal(git(cwd, "rev-parse", "HEAD"), head);
      assert.equal(await readFile(join(cwd, path), "utf8"), "base rule\n");
      assert.equal(
        git(repository, "show", `:${path}`),
        "original staged rule\n",
      );
      assert.equal(
        await readFile(join(repository, path), "utf8"),
        "original saved edit\n",
      );
      assert.equal(
        git(sibling.cwd, "show", `:${path}`),
        "sibling staged rule\n",
      );
      assert.equal(
        await readFile(join(sibling.cwd, path), "utf8"),
        "sibling saved edit\n",
      );
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  });
}
