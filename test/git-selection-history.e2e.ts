import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

test(
  "選んだ行を改名前まで辿り、未保存の編集を保持して HEAD で選び直す",
  { timeout: 60000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-line-history-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      await mkdir(repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      const path = "rates.txt";
      const contents = "Local\nrate = 20\nOverseas\nrate = 20\n";
      await writeFile(
        join(repository, "old.txt"),
        contents.replace("rate = 20", "rate = 10"),
      );
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Original prices");
      await writeFile(join(repository, "old.txt"), contents);
      git(...testGitIdentity, "commit", "-qam", "Raise local rate");
      git("mv", "old.txt", path);
      git(...testGitIdentity, "commit", "-qm", "Rename table");
      await writeFile(
        join(repository, path),
        contents.replace("Overseas", "International"),
      );
      git(...testGitIdentity, "commit", "-qam", "Relabel section");
      const screenshots = process.env.GROVE_SELECTION_SCREENSHOTS;
      const browser = await launchChromium();
      try {
        const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
          ...service.api,
          choose: async () => undefined,
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
        };
        const errors: string[] = [];
        for (const locale of ["ja", "en"] as const) {
          const japanese = locale === "ja";
          const session = await service.create(
            repository,
            `Git selection ${locale}`,
          );
          const page = await browser.newPage({
            viewport: { width: japanese ? 1280 : 390, height: 800 },
          });
          page.setDefaultTimeout(12_000);
          page.on("pageerror", (error) => errors.push(error.message));
          await page.exposeFunction(
            "invoke",
            (operation: string, ...args: unknown[]) =>
              dispatchDesktopRequest(handlers, operation, args),
          );
          await page.addInitScript(
            ({ id, path, locale }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("selected", JSON.stringify(path));
              localStorage.setItem("editing", "true");
              localStorage.setItem("grove.locale", locale);
              Reflect.set(window, "grove", {
                invoke: (operation: string, ...args: unknown[]) =>
                  Reflect.get(window, "invoke")(operation, ...args),
                on: () => () => {},
              });
            },
            { id: session.id, path: path, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          await editor
            .locator(".view-line")
            .filter({ hasText: "Local" })
            .click();
          await page.keyboard.press("Control+Home");
          await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Shift+ArrowDown");
          const title = japanese
            ? "選択範囲の Git 履歴"
            : "Git history for selection";
          async function inspect() {
            const actions = page.getByRole("button", {
              name: japanese ? "このファイルの操作" : "Actions for this file",
              exact: true,
            });
            if ((await actions.getAttribute("aria-expanded")) !== "true")
              await actions.click();
            await page
              .getByRole("searchbox", {
                name: japanese ? "ファイルの操作を検索" : "Search file actions",
              })
              .fill("git history for selection");
            await page
              .getByRole("button", { name: title, exact: true })
              .press("Enter");
          }
          await inspect();
          const dialog = page.getByRole("dialog", { name: title });
          const raised = dialog
            .locator("summary")
            .filter({ hasText: "Raise local rate" });
          await raised.click();
          const patch = dialog.getByRole("region", {
            name: japanese ? "選択範囲の差分" : "Changes in selection",
          });
          await patch
            .getByText(/rate = 10/)
            .first()
            .waitFor();
          assert.equal(await dialog.locator("summary").count(), 2);
          assert.equal(await dialog.getByText(/Relabel section/).count(), 0);
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-patch.png",
            });
          const full = dialog.getByRole("button", {
            name: japanese ? "コミット全体を開く" : "Open full commit",
          });
          await full.click();
          await dialog
            .getByRole("button", {
              name: japanese ? "履歴に戻る" : "Back to history",
            })
            .click();
          await patch.waitFor();
          assert.equal(
            await full.evaluate((button) => button === document.activeElement),
            true,
          );
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await editor.locator(".monaco-editor.focused").waitFor();
          await editor
            .locator(".view-line")
            .filter({ hasText: "International" })
            .click({ button: "right" });
          // Monaco 0.58 ignores mouse-up events for the first 100 ms of a context menu.
          await page
            .getByRole("menuitem", { name: title })
            .click({ delay: 120 });
          await dialog
            .locator("summary")
            .filter({ hasText: "Relabel section" })
            .waitFor();
          assert.equal(await raised.count(), 0);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await editor.locator(".monaco-editor.focused").waitFor();
          await page.keyboard.press("Control+Home");
          await page.keyboard.insertText("Draft");
          await page.keyboard.press("ArrowDown");
          await inspect();
          const preview = dialog.getByRole("textbox", {
            name: japanese ? "HEAD の本文" : "HEAD source",
          });
          await preview.waitFor();
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-head.png",
            });
          await dialog
            .getByRole("button", { name: japanese ? "次の一致" : "Next match" })
            .click();
          await dialog
            .getByRole("button", {
              name: japanese
                ? "選んだ行の履歴を表示"
                : "Show history for these lines",
            })
            .click();
          await dialog
            .locator("summary")
            .filter({ hasText: "Original prices" })
            .waitFor();
          assert.equal(await raised.count(), 0);
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await editor
            .locator(".view-line")
            .filter({ hasText: "DraftLocal" })
            .waitFor();
          assert.equal(
            await readFile(join(session.cwd, path), "utf8"),
            contents.replace("Overseas", "International"),
          );
          await page.close();
        }
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
