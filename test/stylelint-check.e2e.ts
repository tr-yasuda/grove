import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import {
  installStylelintFixture,
  stylelintConfig,
  stylelintDraft,
  stylelintPath,
  stylelintSaved,
} from "./fixtures/editorStylelint.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const firstModule = "packages/site";
const cssPath = `${firstModule}/${stylelintPath}`;
const configPath = `${firstModule}/.stylelintrc.json`;

test("未保存の CSS を承認した作業先で検査し、エディターの指摘位置へ移動する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-stylelint-browser-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(join(repository, "packages/site/src"), { recursive: true });
    await writeFile(join(repository, cssPath), stylelintSaved);
    await writeFile(join(repository, configPath), stylelintConfig);
    await writeFile(join(repository, ".gitignore"), "node_modules/\n");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const browser = await launchChromium();
    try {
      for (const locale of ["ja", "en"]) {
        const ja = locale === "ja";
        const session = await service.api.create(
          repository,
          `CSS 編集 ${locale}`,
        );
        const second = await service.api.create(
          repository,
          `別の CSS 編集 ${locale}`,
        );
        const executable = await installStylelintFixture(
          join(session.cwd, firstModule),
        );
        await installStylelintFixture(join(second.cwd, firstModule));
        const page = await browser.newPage({
          viewport: ja
            ? { width: 1400, height: 800 }
            : { width: 1020, height: 660 },
        });
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        let runs = 0;
        function holdNextResult() {
          const ready = deferred<void>();
          const release = deferred<void>();
          return { ready, release };
        }
        let holding: ReturnType<typeof holdNextResult> | undefined;
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          async (operation: string, ...args: unknown[]) => {
            if (operation === "setDialogLanguage") return;
            assert(Object.hasOwn(service.api, operation), operation);
            const handler: unknown = Reflect.get(service.api, operation);
            assert(typeof handler === "function", operation);
            const result: unknown = Reflect.apply(handler, service.api, args);
            if (operation !== "runStylelint") return result;
            runs++;
            const pending = holding;
            if (!pending) return result;
            const checked: unknown = await result;
            pending.ready.resolve();
            await pending.release.promise;
            return checked;
          },
        );
        await page.addInitScript(
          ({ id, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            Reflect.set(window, "grove", {
              invoke: async (operation: string, ...args: unknown[]) => {
                const invoke: unknown = Reflect.get(window, "invoke");
                if (typeof invoke !== "function") throw new Error("invoke");
                const result: unknown = await invoke(operation, ...args);
                if (operation === "runStylelint")
                  document.documentElement.dataset.stylelintReturned = "true";
                return result;
              },
              on: () => () => {},
            });
          },
          { id: session.id, path: cssPath, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const fileEditor = page.locator('.gc-file-host[aria-busy="false"]');
        await fileEditor.waitFor();
        await fileEditor.locator(".view-line").first().click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(stylelintDraft);
        const action = page.getByRole("button", {
          name: ja ? "Stylelint で検査" : "Check with Stylelint",
          exact: true,
        });
        await action.focus();
        await page.keyboard.press("Enter");
        const confirmLabel = ja ? "Stylelint を実行" : "Run Stylelint";
        const confirm = page.getByRole("dialog", { name: confirmLabel });
        const approve = confirm.getByRole("button", {
          name: confirmLabel,
          exact: true,
        });
        await confirm.getByText(cssPath, { exact: true }).waitFor();
        await confirm.getByText(session.cwd, { exact: true }).waitFor();
        await confirm.getByText(executable, { exact: true }).waitFor();
        await confirm
          .getByText(join(session.cwd, configPath), { exact: true })
          .waitFor();
        assert.equal(runs, 0);
        const screenshot = process.env.GROVE_STYLELINT_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-confirm.png`,
          });
        const cancel = confirm.getByRole("button", {
          name: ja ? "キャンセル" : "Cancel",
          exact: true,
        });
        assert.equal(
          await cancel.evaluate((button) => document.activeElement === button),
          true,
        );
        await page.keyboard.press("Escape");
        await confirm.waitFor({ state: "hidden" });
        assert.equal(
          await action.evaluate((button) => document.activeElement === button),
          true,
        );
        assert.equal(runs, 0);
        await action.click();
        await approve.click();
        const issues = page
          .getByRole("region", {
            name: ja ? "問題" : "Problems",
            exact: true,
          })
          .getByRole("region", { name: "Stylelint", exact: true });
        const finding = issues.getByRole("button", {
          name: /2:17.*color-no-invalid-hex/,
        });
        await finding.waitFor();
        assert.equal(runs, 1);
        assert.equal(
          await readFile(join(session.cwd, cssPath), "utf8"),
          stylelintSaved,
        );
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-problems.png`,
          });
        await finding.focus();
        await page.keyboard.press("Enter");
        await page.keyboard.insertText("/* moved */");
        await fileEditor
          .locator(".view-line")
          .filter({ hasText: "/* moved */#GGG" })
          .waitFor();
        await finding.waitFor({ state: "hidden" });

        const changedConfig = join(session.cwd, configPath);
        await action.click();
        await approve.waitFor();
        await writeFile(changedConfig, '{"rules":{}}\n');
        await approve.click();
        await issues
          .getByRole("alert")
          .getByText(ja ? /照合できませんでした/ : /Could not verify/)
          .waitFor();
        await writeFile(changedConfig, stylelintConfig);

        async function startHeldCheck() {
          const pending = holdNextResult();
          holding = pending;
          await page.evaluate(() => {
            delete document.documentElement.dataset.stylelintReturned;
          });
          await action.press("Enter");
          await approve.press("Enter");
          await issues
            .getByText(ja ? "検査中…" : "Checking…", { exact: true })
            .waitFor();
          await Promise.race([
            pending.ready.promise,
            pause(8_000, undefined, { ref: false }).then(() =>
              assert.fail("Stylelint の結果が届きませんでした。"),
            ),
          ]);
          return pending;
        }

        const edited = await startHeldCheck();
        await fileEditor.locator(".view-line").last().click();
        await page.keyboard.insertText("/* edited during lint */");
        await issues.waitFor({ state: "hidden" });
        edited.release.resolve();
        await page
          .locator("html[data-stylelint-returned=true]")
          .waitFor({ state: "attached" });
        await issues.waitFor({ state: "hidden" });

        const switched = await startHeldCheck();
        page.once("dialog", (dialog) => dialog.accept());
        await page
          .getByRole("button", { name: new RegExp(`^別の CSS 編集 ${locale}`) })
          .click();
        await issues.waitFor({ state: "hidden" });
        switched.release.resolve();
        await page
          .locator("html[data-stylelint-returned=true]")
          .waitFor({ state: "attached" });
        holding = undefined;
        await page
          .getByRole("button", { name: ja ? "ファイル" : "Files", exact: true })
          .click();
        for (const folder of [
          "packages/",
          "packages/site/",
          "packages/site/src/",
        ])
          await page.getByTitle(folder, { exact: true }).click();
        await page.getByTitle(cssPath, { exact: true }).click();
        await fileEditor.waitFor();
        await action.click();
        await confirm.getByText(second.cwd, { exact: true }).waitFor();
        await approve.click();
        await issues
          .getByText(ja ? "指摘はありません。" : "No Stylelint issues.", {
            exact: true,
          })
          .waitFor();
        const ignore = join(second.cwd, firstModule, ".stylelintignore");
        await writeFile(ignore, stylelintPath + "\n");
        await action.click();
        await confirm.getByText(ignore, { exact: true }).waitFor();
        await approve.click();
        await issues
          .getByText(
            ja
              ? "このファイルは Stylelint の無視設定に該当します。"
              : "Stylelint ignored this file.",
            { exact: true },
          )
          .waitFor();
        assert.equal(runs, 6);
        await rm(ignore);
        await page
          .getByRole("button", {
            name: ja ? "このファイルの操作" : "Actions for this file",
            exact: true,
          })
          .click();
        const query = page.getByRole("searchbox", {
          name: ja ? "ファイルの操作を検索" : "Search file actions",
        });
        const check = ja ? "Check with Stylelint" : "Stylelint で検査";
        await query.fill(check);
        const startButton = await action.elementHandle();
        const pending = await startHeldCheck();
        const stop = page.getByRole("button", {
          name: ja ? "Stylelint を中止" : "Stop Stylelint",
          exact: true,
        });
        await stop.waitFor();
        assert(
          await stop.evaluate(
            (button, original) =>
              button === original && document.activeElement === button,
            startButton,
          ),
        );
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-cancel-action.png`,
          });
        await page.keyboard.press("Enter");
        await issues
          .getByText(
            ja
              ? "Stylelint の検査を中止しました。"
              : "The Stylelint check was stopped.",
            { exact: true },
          )
          .waitFor();
        assert.equal(await query.inputValue(), check);
        assert(
          await action.evaluate((button) => document.activeElement === button),
        );
        pending.release.resolve();
        holding = undefined;
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
