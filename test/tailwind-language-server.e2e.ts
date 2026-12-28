import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import {
  htmlClassStart,
  htmlFile,
  htmlSource,
  linkTailwind,
  tailwindRepository,
  tailwindServerConfig,
  tailwindStylesheet,
  tsxClassStart,
  tsxFile,
  tsxSource,
} from "./fixtures/tailwindLanguage.ts";

const nodeModules = process.env.GROVE_TAILWIND_NODE_MODULES;
const screenshots = process.env.GROVE_TAILWIND_SCREENSHOTS;

test(
  "Tailwind の起動を確認し、TSX と HTML のクラスを補完して Undo で戻せる",
  {
    skip:
      !nodeModules &&
      "GROVE_TAILWIND_NODE_MODULES を設定すると実サーバーで検証します。",
  },
  async () => {
    assert(nodeModules);
    const root = await mkdtemp(join(tmpdir(), "grove-tailwind-browser-"));
    const previousWorktrees = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(root, "worktrees");
    const service = new Service(join(root, "profile.sqlite"), () => {});
    const repo = join(root, "repo");
    const executable = tailwindServerConfig(nodeModules).executable;

    try {
      await tailwindRepository(repo);
      const browser = await launchChromium();
      try {
        for (const locale of ["ja", "en"] as const) {
          const ja = locale === "ja";
          const file = ja ? tsxFile : htmlFile;
          const source = ja ? tsxSource : htmlSource;
          const classStart = ja ? tsxClassStart : htmlClassStart;
          const session = await service.api.create(repo, locale);
          await linkTailwind(session.cwd, nodeModules);
          const page = await browser.newPage({
            viewport: ja
              ? { width: 1340, height: 840 }
              : { width: 960, height: 680 },
          });
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          page.setDefaultTimeout(20_000);
          await page.exposeFunction(
            "invoke",
            (key: string, ...args: unknown[]) =>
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
                key,
                args,
              ),
          );
          await page.addInitScript(
            ({ id, file, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(file));
              Reflect.set(window, "grove", {
                invoke: Reflect.get(window, "invoke"),
                on: () => () => {},
              });
            },
            { id: session.id, file, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          await editor.waitFor();

          const panelName = ja ? "言語サーバー" : "Language server";
          const configure = ja
            ? "言語サーバーを設定"
            : "Configure language server";
          await page
            .getByRole("button", { name: panelName, exact: true })
            .click();
          const panel = page.getByRole("region", {
            name: panelName,
            exact: true,
          });
          await panel.getByRole("button", { name: configure }).click();
          const setup = page.getByRole("dialog", { name: configure });
          await setup
            .getByRole("checkbox", { name: "Tailwind CSS v4" })
            .check();
          await setup
            .getByRole("textbox", {
              name: ja ? "実行ファイルの絶対パス" : "Executable absolute path",
            })
            .fill(executable);
          await setup
            .getByRole("textbox", {
              name: ja
                ? "Tailwind CSS の相対パス"
                : "Tailwind CSS relative path",
            })
            .fill(tailwindStylesheet);
          await setup
            .getByRole("button", {
              name: ja ? "実行内容を確認" : "Review launch",
            })
            .click();

          const confirmation = page.getByRole("dialog", {
            name: ja
              ? "言語サーバーの起動を確認"
              : "Confirm language server launch",
          });
          await confirmation.getByText(session.cwd, { exact: true }).waitFor();
          await confirmation
            .getByText(tailwindStylesheet, { exact: true })
            .waitFor();
          assert.equal(service.api.languageServerStatus(session.id), undefined);
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-approval.png`,
            });
          await confirmation
            .getByRole("button", {
              name: ja ? "標準入出力で起動" : "Launch over stdio",
            })
            .click();
          await panel
            .getByText(ja ? "接続済み" : "Connected", { exact: true })
            .waitFor();

          assert.equal(
            await panel
              .getByRole("region", {
                name: ja ? "言語サーバーの診断" : "Language server diagnostics",
              })
              .count(),
            0,
          );
          const lines = editor.locator(".view-line");
          const prefix = "bg-worktree-m";
          const utility = "bg-worktree-mint";
          async function focusClass() {
            await lines.filter({ hasText: classStart }).click();
            await page.keyboard.press("Home");
            for (let index = 0; index < classStart.length; index++)
              await page.keyboard.press("ArrowRight");
          }
          const showCompletion = panel.getByRole("button", {
            name: ja ? "補完を表示" : "Show completion",
          });
          await focusClass();
          await page.keyboard.insertText(prefix);
          await lines.filter({ hasText: classStart + prefix + '"' }).waitFor();
          await showCompletion.click();
          const candidate = page
            .locator(".suggest-widget")
            .getByText(utility, { exact: true });
          await candidate.waitFor();
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-completion.png`,
            });
          await page.keyboard.press("Enter");
          await lines.filter({ hasText: classStart + utility + '"' }).waitFor();
          await page.keyboard.press("ArrowLeft");
          await panel
            .getByRole("button", {
              name: ja ? "クイックドキュメント" : "Quick documentation",
            })
            .click();
          await panel.getByText(new RegExp(`\\.${utility}\\b`)).waitFor();
          await lines.filter({ hasText: classStart + utility + '"' }).click();
          await page.keyboard.press("Control+z");
          await lines.filter({ hasText: classStart + prefix + '"' }).waitFor();
          if (ja) {
            await focusClass();
            for (let index = 0; index < prefix.length; index++)
              await page.keyboard.press("Shift+ArrowRight");
            await page.keyboard.insertText("hover");
            await showCompletion.click();
            await page
              .locator(".suggest-widget")
              .getByText("hover:", { exact: true })
              .waitFor();
            await page.keyboard.press("Enter");
            await lines.filter({ hasText: classStart + 'hover:"' }).waitFor();
            await page.locator(".suggest-widget.visible").waitFor();
          }
          assert.equal(await readFile(join(session.cwd, file), "utf8"), source);
          assert.deepEqual(errors, []);
          await panel
            .getByRole("button", {
              name: ja ? "言語サーバーを停止" : "Stop language server",
            })
            .click();
          await page.close();
        }
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
      else process.env.ADE_WORKTREES = previousWorktrees;
      await rm(root, { recursive: true, force: true });
    }
  },
);
