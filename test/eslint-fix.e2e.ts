import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import {
  installEslintFixture,
  lintBookmarkDraft,
  lintBookmarkFixed,
  lintBulkDraft,
  lintFixConfig,
  lintFixDraft,
  lintFixedDraft,
  lintLeadingBomDraft,
  lintLeadingBomFixed,
  lintPath,
  savedLintSource,
} from "./fixtures/editorEslint.ts";
import { installPrettierFixture } from "./fixtures/editorPrettier.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

// Holding the request past teardown requires Monaco 0.58's worker protocol.
// Use a public API if Monaco adds a way to suspend an individual diff request.
function holdNextPreviewDiff(page: Page) {
  return page.evaluateHandle(() => {
    const post = Worker.prototype.postMessage;
    let deliver: (() => void) | undefined;
    let missingModels = false;
    Worker.prototype.postMessage = function (
      this: Worker,
      message: unknown,
      ...options: unknown[]
    ) {
      if (
        deliver ||
        !message ||
        typeof message !== "object" ||
        !("method" in message) ||
        message.method !== "$computeDiff" ||
        !("req" in message)
      ) {
        Reflect.apply(post, this, [message, ...options]);
        return;
      }
      const receive = (
        event: MessageEvent<{ seq?: string; res?: unknown }>,
      ) => {
        if (event.data.seq !== message.req) return;
        this.removeEventListener("message", receive);
        missingModels = event.data.res === null;
      };
      this.addEventListener("message", receive);
      deliver = () => Reflect.apply(post, this, [message, ...options]);
    };
    return {
      pending: () => deliver !== undefined,
      release: () => {
        Worker.prototype.postMessage = post;
        deliver?.();
      },
      missingModels: () => missingModels,
    };
  });
}

const scratch = await mkdtemp(join(tmpdir(), "grove-eslint-fix-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, lintPath), savedLintSource);
  await writeFile(join(repository, "eslint.config.mjs"), lintFixConfig);
  await writeFile(join(repository, ".gitignore"), "/node_modules/\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const handlers = {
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
  const errors: string[] = [];
  const screenshot = process.env.GROVE_ESLINT_FIX_SCREENSHOTS;
  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const session = await service.api.create(repository, `ESLint ${locale}`);
    const executable = await installEslintFixture(session.cwd);
    const page = await browser.newPage({
      viewport: ja ? { width: 1400, height: 850 } : { width: 850, height: 690 },
    });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    let runs = 0;
    let lastLintSource: unknown;
    let delayed:
      | {
          ready: ReturnType<typeof deferred<void>>;
          release: ReturnType<typeof deferred<void>>;
        }
      | undefined;
    await page.exposeFunction(
      "invoke",
      async (operation: string, ...args: unknown[]) => {
        if (operation === "setDialogLanguage") return;
        const result: unknown = await dispatchDesktopRequest(
          handlers,
          operation,
          args,
        );
        if (operation === "runEslint") {
          runs++;
          lastLintSource = args[3];
          const hold = delayed;
          if (hold) {
            hold.ready.resolve();
            await hold.release.promise;
          }
        }
        return result;
      },
    );
    await page.addInitScript(
      ({ id, path, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
        const invoke: Window["grove"]["invoke"] = Reflect.get(window, "invoke");
        let replies = 0;
        window.grove = {
          invoke: async (operation, ...args) => {
            const result = await invoke(operation, ...args);
            if (operation === "runEslint")
              document.documentElement.dataset.eslintReplies = String(
                ++replies,
              );
            return result;
          },
          on: () => () => {},
        };
      },
      { id: session.id, path: lintPath, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);

    const host = page.locator('.gc-file-host[aria-busy="false"]');
    const currentLine = host.locator(".view-line");
    await currentLine.first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(lintFixDraft.slice(savedLintSource.length));

    const bookmark = host.locator(".gc-line-bookmark");
    await currentLine.first().click();
    await page
      .getByRole("button", {
        name: ja ? "現在行をブックマーク" : "Bookmark current line",
        exact: true,
      })
      .press("Enter");
    await bookmark.waitFor();

    const action = page.getByRole("button", {
      name: ja ? "ESLint の修正を確認" : "Preview ESLint fixes",
      exact: true,
    });
    const confirmLabel = ja ? "ESLint の自動修正を実行" : "Run ESLint autofix";
    const confirmation = page.getByRole("dialog", { name: confirmLabel });
    const preview = page.getByRole("dialog", {
      name: ja ? "ESLint の修正差分" : "ESLint fixes",
      exact: true,
    });
    const apply = preview.getByRole("button", {
      name: ja ? "適用" : "Apply",
      exact: true,
    });
    const enabledApply = preview.getByRole("button", {
      name: ja ? "適用" : "Apply",
      exact: true,
      disabled: false,
    });
    const disk = join(session.cwd, lintPath);
    await action.press("Enter");
    await confirmation.getByText(lintPath, { exact: true }).waitFor();
    await confirmation.getByText(session.cwd, { exact: true }).waitFor();
    await confirmation.getByText(executable, { exact: true }).waitFor();
    await confirmation
      .getByText(join(session.cwd, "eslint.config.mjs"), { exact: true })
      .waitFor();
    assert.equal(runs, 0);
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${locale}-confirm.png` });

    const run = () =>
      confirmation
        .getByRole("button", { name: confirmLabel, exact: true })
        .click();
    await run();
    await preview.getByText("no-console", { exact: true }).waitFor();
    await preview.getByText("2:17", { exact: true }).waitFor();
    assert.equal(
      await preview.getByRole("button", { name: /no-console/ }).count(),
      0,
    );
    await preview
      .locator(".view-line")
      .filter({ hasText: /var\s+draftOnly/ })
      .waitFor();
    await preview
      .locator(".view-line")
      .filter({ hasText: /let\s+draftOnly.*;$/ })
      .waitFor();
    await currentLine.filter({ hasText: /var\s+draftOnly/ }).waitFor();
    assert.equal(await readFile(disk, "utf8"), savedLintSource);
    if (screenshot) {
      await enabledApply.waitFor();
      await page.screenshot({ path: `${screenshot}-${locale}-preview.png` });
    }
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "hidden" });
    await currentLine.filter({ hasText: /var\s+draftOnly/ }).waitFor();

    if (ja) {
      const hold = { ready: deferred<void>(), release: deferred<void>() };
      delayed = hold;
      await action.click();
      await run();
      try {
        await Promise.race([
          hold.ready.promise,
          pause(8000, undefined, { ref: false }).then(() =>
            assert.fail("ESLint の結果が届きませんでした。"),
          ),
        ]);
        await currentLine.first().click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" fresh");
        await currentLine
          .getByText("// checked in fresh", { exact: true })
          .waitFor();
        await page.keyboard.press("Control+z");
        await currentLine.getByText("// checked in", { exact: true }).waitFor();
      } finally {
        delayed = undefined;
        hold.release.resolve();
      }
      await page
        .locator('html[data-eslint-replies="2"]')
        .waitFor({ state: "attached" });
      await preview.waitFor({ state: "hidden" });
    }

    await action.click();
    await run();
    await apply.click();
    await preview.waitFor({ state: "hidden" });
    await currentLine.filter({ hasText: /let\s+draftOnly.*;$/ }).waitFor();
    await host.locator(".monaco-editor.focused").waitFor();
    await bookmark.waitFor();
    assert.equal(await readFile(disk, "utf8"), savedLintSource);
    const problems = page.getByRole("region", {
      name: ja ? "問題" : "Problems",
    });
    await problems.getByRole("button", { name: /no-console/ }).waitFor();
    await page.keyboard.press("Control+z");
    await currentLine.filter({ hasText: /var\s+draftOnly.*\)$/ }).waitFor();
    await bookmark.waitFor();
    await problems
      .getByText("no-console", { exact: true })
      .waitFor({ state: "hidden" });
    await page.keyboard.press("Control+y");
    await currentLine.filter({ hasText: /let\s+draftOnly.*;$/ }).waitFor();
    await page
      .getByRole("button", { name: ja ? "保存" : "Save", exact: true })
      .click();
    await page.getByText(ja ? "保存済み" : "Saved", { exact: true }).waitFor();
    assert.equal(await readFile(disk, "utf8"), lintFixedDraft);
    assert.equal(
      await readFile(join(repository, lintPath), "utf8"),
      savedLintSource,
    );
    assert.equal(runs, ja ? 3 : 2);
    await action.click();
    await run();
    await problems
      .getByText(
        ja
          ? "ESLint による自動修正はありません。"
          : "ESLint made no automatic fixes.",
        { exact: true },
      )
      .waitFor();
    assert.equal(await preview.count(), 0);

    if (ja) {
      await installPrettierFixture(session.cwd);
      const prettier = page.getByRole("button", {
        name: "Prettier で整形",
        exact: true,
      });
      await currentLine.first().click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(lintLeadingBomDraft.replace(";", ""));
      await prettier.click();
      await page
        .getByRole("dialog", { name: "Prettier を実行" })
        .getByRole("button", { name: "Prettier を実行", exact: true })
        .click();
      const prettierPreview = page.getByRole("dialog", { name: "整形の差分" });
      await prettierPreview
        .getByRole("button", { name: "適用", exact: true })
        .click();
      await prettierPreview.waitFor({ state: "hidden" });
      await host.locator(".monaco-editor.focused").waitFor();

      await action.click();
      await run();
      await preview.getByText("1:18", { exact: true }).waitFor();
      assert.equal(lastLintSource, lintLeadingBomDraft);
      await apply.click();
      await preview.waitFor({ state: "hidden" });
      await problems
        .getByRole("button", { name: /1:18.*no-console/ })
        .waitFor();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.getByText("保存済み", { exact: true }).waitFor();
      assert.equal(await readFile(disk, "utf8"), lintLeadingBomFixed);

      await currentLine.first().click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(lintBulkDraft);
      await action.click();
      await run();
      await preview
        .getByText(
          "変更箇所が多く、行ブックマークを保ったまま適用できません。",
          { exact: true },
        )
        .waitFor();
      assert.equal(await apply.isDisabled(), true);
      assert.equal(await readFile(disk, "utf8"), lintLeadingBomFixed);
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "hidden" });

      await currentLine.first().click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(lintBookmarkDraft);
      await currentLine.getByText("//", { exact: true }).click();
      await page
        .getByRole("button", { name: "現在行をブックマーク", exact: true })
        .press("Enter");
      await bookmark.waitFor();
      await action.click();
      await run();
      await apply.click();
      await preview.waitFor({ state: "hidden" });
      await currentLine.getByText("A;", { exact: true }).waitFor();
      await bookmark.waitFor();
      await host.locator(".monaco-editor.focused").waitFor();
      await page.keyboard.press("Control+z");
      await currentLine.getByText("a", { exact: true }).waitFor();
      await bookmark.waitFor();
      await page.keyboard.press("Control+y");
      await currentLine.getByText("A;", { exact: true }).waitFor();
      await bookmark.waitFor();
      await page.getByRole("button", { name: "保存", exact: true }).click();
      await page.getByText("保存済み", { exact: true }).waitFor();
      assert.equal(await readFile(disk, "utf8"), lintBookmarkFixed);

      await currentLine.first().click();
      await page.keyboard.press("Control+a");
      await page.keyboard.insertText(lintFixDraft);
      await action.click();
      const diffRequest = await holdNextPreviewDiff(page);
      try {
        await run();
        await page.waitForFunction((request) => request.pending(), diffRequest);
        assert.equal(await apply.isDisabled(), true);
        await page.keyboard.press("Escape");
        await preview.waitFor({ state: "hidden" });
      } finally {
        await diffRequest.evaluate((request) => request.release());
      }
      await page.waitForFunction(
        (request) => request.missingModels(),
        diffRequest,
      );
      await diffRequest.dispose();
      await currentLine.filter({ hasText: /var\s+draftOnly/ }).waitFor();
      assert.equal(await readFile(disk, "utf8"), lintBookmarkFixed);

      await action.click();
      await run();
      await enabledApply.waitFor();
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "hidden" });
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
