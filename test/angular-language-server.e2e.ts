import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Browser, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const executable = process.env.GROVE_NGSERVER;
const modules = process.env.GROVE_ANGULAR_NODE_MODULES;
const screenshots = process.env.GROVE_ANGULAR_LSP_SCREENSHOTS;
const project = "client";
const template = "client/widget.html";
const component = "client/widget.ts";
const external = "<p>{{ tot }}</p>\n";
const completedExternal = "<p>{{ total }}</p>\n";
const inline = 'template: "<p>{{ mess }}</p>",';
const completedInline = 'template: "<p>{{ message }}</p>",';
const componentSource = [
  "import { Component } from '@angular/core';",
  "@Component({ selector: 'app-widget', templateUrl: './widget.html' })",
  "export class Widget {",
  "  total = 42;",
  "}",
  "@Component({",
  "  selector: 'app-message',",
  "  " + inline,
  "})",
  "export class InlineWidget {",
  "  message = 'Hello';",
  "}",
  "",
].join("\n");

async function moveTo(page: Page, word: string, column: number) {
  const line = page
    .locator(".gc-file-host .view-line")
    .filter({ hasText: word });
  await line.click();
  await page.keyboard.press("Home");
  for (let index = 0; index < column; index++)
    await page.keyboard.press("ArrowRight");
}

for (const locale of ["ja", "en"] as const) {
  test(
    `Angular の外部・インラインテンプレートを補完して定義・参照へ移動する (${locale})`,
    {
      skip:
        !executable &&
        !modules &&
        "GROVE_NGSERVER と GROVE_ANGULAR_NODE_MODULES を設定すると実サーバーで検証します。",
    },
    async () => {
      assert(
        executable && modules,
        "Set GROVE_NGSERVER and GROVE_ANGULAR_NODE_MODULES",
      );
      const ja = locale === "ja";
      const scratch = await mkdtemp(join(tmpdir(), "grove-angular-lsp-"));
      const previous = process.env.ADE_WORKTREES;
      process.env.ADE_WORKTREES = join(scratch, "trees");
      const repo = join(scratch, "repo");
      const service = new Service(join(scratch, "profile.sqlite"), () => {});
      let browser: Browser | undefined;
      let page: Page | undefined;
      async function screenshot(state: string) {
        if (screenshots)
          await page?.screenshot({
            path: `${screenshots}-${locale}-${state}.png`,
          });
      }

      try {
        await mkdir(join(repo, project), { recursive: true });
        await writeFile(join(repo, template), external);
        await writeFile(join(repo, component), componentSource);
        await writeFile(
          join(repo, project, "index.html"),
          "<p>Still regular HTML</p>\n",
        );
        await writeFile(
          join(repo, project, "tsconfig.json"),
          JSON.stringify({
            compilerOptions: {
              target: "ES2022",
              module: "esnext",
              moduleResolution: "bundler",
              experimentalDecorators: true,
              strict: true,
            },
            angularCompilerOptions: { strictTemplates: true },
            include: ["*.ts"],
          }),
        );
        await writeFile(
          join(repo, project, "package.json"),
          JSON.stringify({ name: "angular-example", private: true }),
        );
        const git = (...args: string[]) =>
          execFileSync("git", args, { cwd: repo });
        git("init", "-q");
        git("add", ".");
        git(...testGitIdentity, "commit", "-qm", "Initial");
        const session = await service.api.create(repo, locale);
        await symlink(
          modules,
          join(session.cwd, project, "node_modules"),
          "junction",
        );
        browser = await launchChromium();
        page = await browser.newPage({
          viewport: ja
            ? { width: 1400, height: 820 }
            : { width: 960, height: 680 },
        });
        page.setDefaultTimeout(20_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction("invoke", (key: string, ...args: unknown[]) =>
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
          ({ id, path, locale }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            Reflect.set(window, "grove", {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            });
          },
          { id: session.id, path: template, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const editor = page.locator('.gc-file-host[aria-busy="false"]');
        await editor.waitFor();
        const languageServer = ja ? "言語サーバー" : "Language server";
        const configure = ja
          ? "言語サーバーを設定"
          : "Configure language server";
        const toolbar = page.getByRole("button", {
          name: languageServer,
          exact: true,
        });
        await toolbar.click();
        await page
          .getByRole("button", { name: configure, exact: true })
          .click();
        const form = page.getByRole("dialog", { name: configure });
        await form
          .getByRole("textbox", {
            name: ja ? "実行ファイルの絶対パス" : "Executable absolute path",
          })
          .fill(executable);
        await form
          .getByRole("textbox", {
            name: ja
              ? "引数（JSON 文字列の配列）"
              : "Arguments (JSON array of strings)",
          })
          .fill(
            JSON.stringify([
              "--stdio",
              "--tsProbeLocations",
              modules,
              "--ngProbeLocations",
              modules,
            ]),
          );
        await form
          .getByRole("checkbox", { name: "Angular Language Service" })
          .check();
        await form
          .getByRole("textbox", {
            name: ja
              ? "Angular プロジェクトの相対パス"
              : "Angular project relative path",
          })
          .fill(project);
        await form
          .getByRole("button", {
            name: ja ? "実行内容を確認" : "Review launch",
          })
          .click();
        const confirmation = page.getByRole("dialog", {
          name: ja
            ? "言語サーバーの起動を確認"
            : "Confirm language server launch",
        });
        await confirmation.getByText(project, { exact: true }).waitFor();
        assert.equal(service.api.languageServerStatus(session.id), undefined);
        await screenshot("confirmation");
        await confirmation
          .getByRole("button", {
            name: ja ? "標準入出力で起動" : "Launch over stdio",
          })
          .click();
        const panel = page.getByRole("region", {
          name: languageServer,
          exact: true,
        });
        const completion = panel.getByRole("button", {
          name: ja ? "補完を表示" : "Show completion",
        });
        await panel
          .getByText(ja ? "接続済み" : "Connected", { exact: true })
          .waitFor();
        const diagnostics = panel.getByRole("region", {
          name: ja ? "言語サーバーの診断" : "Language server diagnostics",
        });
        await diagnostics
          .getByText(
            ja
              ? "サーバーが診断に本文の版を付けていません。"
              : "The server supplied diagnostics without a document version.",
          )
          .waitFor();

        await moveTo(page, "tot", 9);
        await completion.click();
        const suggestions = page.locator(".suggest-widget.visible");
        await suggestions.getByText("total", { exact: true }).waitFor();
        await screenshot("external-completion");
        await suggestions.getByText("total", { exact: true }).click();
        await editor.getByText("total", { exact: false }).waitFor();
        assert.equal(
          await readFile(join(session.cwd, template), "utf8"),
          external,
        );
        await page
          .getByRole("button", { name: ja ? "保存" : "Save", exact: true })
          .click();
        await page
          .getByText(ja ? "保存済み" : "Saved", { exact: true })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, template), "utf8"),
          completedExternal,
        );

        await moveTo(page, "total", 8);
        const definition = ja ? "定義を検索" : "Find definition";
        await panel.getByRole("button", { name: definition }).click();
        const target = panel
          .getByRole("region", { name: definition })
          .getByRole("button", { name: "client/widget.ts:4:3" });
        await target.waitFor();
        const references = ja ? "参照を検索" : "Find references";
        await panel.getByRole("button", { name: references }).click();
        const locations = panel.getByRole("region", { name: references });
        await locations
          .getByRole("button", { name: "client/widget.html:1:7" })
          .waitFor();
        const declaration = locations.getByRole("button", {
          name: "client/widget.ts:4:3",
        });
        await declaration.waitFor();
        await screenshot("references");
        await declaration.click();

        await editor
          .locator(".view-line")
          .filter({ hasText: "InlineWidget" })
          .waitFor();
        const inlineRow = editor
          .locator(".view-line")
          .filter({ hasText: inline });
        await inlineRow.waitFor();
        await toolbar.click();
        await moveTo(page, inline, inline.indexOf("mess") + "mess".length);
        await completion.click();
        await suggestions.getByText("message", { exact: true }).waitFor();
        await screenshot("inline-completion");
        await suggestions.getByText("message", { exact: true }).click();
        await editor
          .locator(".view-line")
          .filter({ hasText: completedInline })
          .waitFor();
        assert.equal(
          await readFile(join(session.cwd, component), "utf8"),
          componentSource,
        );
        await moveTo(
          page,
          completedInline,
          completedInline.indexOf("message") + 2,
        );
        await panel.getByRole("button", { name: references }).click();
        const usageColumn = ("  " + completedInline).indexOf("message") + 1;
        await locations
          .getByRole("button", { name: `client/widget.ts:8:${usageColumn}` })
          .waitFor();
        await locations
          .getByRole("button", { name: "client/widget.ts:11:3" })
          .waitFor();
        await panel.getByRole("button", { name: definition }).click();
        await panel
          .getByRole("region", { name: definition })
          .getByRole("button", { name: "client/widget.ts:11:3" })
          .click();
        await page.keyboard.press("Control+z");
        await editor
          .locator(".view-line")
          .filter({ hasText: inline })
          .waitFor();

        await page
          .getByRole("button", { name: "client/index.html", exact: true })
          .click();
        await editor
          .locator(".view-line")
          .filter({ hasText: "Still regular HTML" })
          .waitFor();
        await toolbar.click();
        await panel
          .getByText(
            ja
              ? "このファイルを Angular の対象として確認できません。使用元を変更した場合は開き直してください。"
              : "Angular could not verify this file. Reopen it if its component has changed.",
            { exact: true },
          )
          .waitFor();
        assert.equal(await completion.count(), 0);
        await panel
          .getByRole("button", {
            name: ja ? "言語サーバーを停止" : "Stop language server",
          })
          .click();
        await panel
          .getByText(ja ? "未接続" : "Disconnected", { exact: true })
          .waitFor();
        assert.deepEqual(errors, []);
      } catch (error) {
        await screenshot("failure");
        throw error;
      } finally {
        await browser?.close();
        await service.shutdown();
        service.store.db.close();
        if (previous === undefined) delete process.env.ADE_WORKTREES;
        else process.env.ADE_WORKTREES = previous;
        await rm(scratch, { recursive: true, force: true });
      }
    },
  );
}
