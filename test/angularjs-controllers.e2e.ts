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

test(
  "HTML の AngularJS コントローラーから登録行を選んで開く",
  { timeout: 60_000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-angularjs-browser-"));
    const previousWorktrees = process.env.ADE_WORKTREES;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const repository = join(scratch, "repo");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const source =
      '<tr data-ng-controller="OrderController as order"><td>注文</td></tr>\n';
    const destination =
      'angular.module("sales").controller("OrderController", Order);\n';
    const alternate =
      'angular.module("admin").controller("OrderController", AdminOrder);\n';
    const alternatePath =
      "other-admin-application/angularjs-order-controller.js";
    try {
      await mkdir(repository);
      await writeFile(join(repository, "index.html"), source);
      await writeFile(join(repository, "orders.js"), destination);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".", "--force");
      git(...testGitIdentity, "commit", "-qm", "注文を表示する");
      const { id } = await service.api.create(repository, "注文");
      const checkout = service.store.get(id).cwd;
      await mkdir(join(checkout, "other-admin-application"));
      await writeFile(join(checkout, alternatePath), alternate);
      await writeFile(join(repository, "parent-only.js"), destination);

      const browser = await launchChromium();
      try {
        const errors: string[] = [];
        const screenshots = process.env.GROVE_ANGULARJS_SCREENSHOTS;
        async function open(locale: "ja" | "en", width: number) {
          const page = await browser.newPage({
            viewport: { width, height: 760 },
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
            ({ id, locale }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify("index.html"));
              window.grove = { invoke: window.invoke, on: () => () => {} };
            },
            { id, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          return page;
        }

        const editor = (page: Page) =>
          page.locator('.gc-file-host[aria-busy="false"]');
        const line = (page: Page, contents: string) =>
          editor(page).locator(".view-line").filter({ hasText: contents });

        async function begin(page: Page, title: string) {
          await line(page, "data-ng-controller").click();
          await page.keyboard.press("Home");
          for (
            let index = 0;
            index < source.indexOf("OrderController") + 1;
            index++
          )
            await page.keyboard.press("ArrowRight");
          await page.getByRole("button", { name: title }).click();
          return page.getByRole("region", { name: title });
        }

        async function filterActions(page: Page, locale: "ja" | "en") {
          const opener = page.getByRole("button", {
            name:
              locale === "ja" ? "このファイルの操作" : "Actions for this file",
            exact: true,
          });
          await opener.click();
          const query = page.getByRole("searchbox", {
            name:
              locale === "ja" ? "ファイルの操作を検索" : "Search file actions",
          });
          const custom = page.getByRole("button", {
            name:
              locale === "ja"
                ? "カスタム要素の登録を探す"
                : "Find custom element registrations",
          });
          const angular = page.getByRole("button", { name: /AngularJS/ });
          await query.fill(
            locale === "ja"
              ? "Find custom element registrations"
              : "カスタム要素の登録を探す",
          );
          await custom.waitFor();
          await angular.waitFor({ state: "hidden" });
          await query.fill(
            locale === "ja"
              ? "Find AngularJS controller registrations"
              : "AngularJS のコントローラーを探す",
          );
          await angular.waitFor();
          assert.equal(
            await angular.innerText(),
            locale === "ja"
              ? "AngularJS のコントローラーを探す"
              : "Find AngularJS controller registrations",
          );
          await custom.waitFor({ state: "hidden" });
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-${locale}-actions.png`,
            });
          await opener.click();
        }

        const page = await open("ja", 1340);
        await filterActions(page, "ja");
        const title = "AngularJS のコントローラーを探す";
        const results = await begin(page, title);
        const original = results.getByRole("button", { name: "orders.js:1:1" });
        await original.waitFor();
        const candidates = await results
          .getByRole("listitem")
          .allTextContents();
        assert.deepEqual(candidates.sort(), [
          "orders.js:1:1",
          `${alternatePath}:1:1`,
        ]);
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-ja.png` });

        await writeFile(
          join(checkout, "orders.js"),
          `// 外部で編集\n${destination}`,
        );
        await original.click();
        await results
          .getByRole("alert")
          .filter({ hasText: "ファイルが変更された" })
          .waitFor();
        await results.getByRole("button", { name: "再検索" }).click();
        const moved = results.getByRole("button", { name: "orders.js:2:1" });
        await moved.waitFor();
        await writeFile(
          join(checkout, "index.html"),
          source + "<!--外部でHTMLを編集-->\n",
        );
        await moved.click();
        await results
          .getByRole("alert")
          .filter({ hasText: "ファイルが変更された" })
          .waitFor();
        await writeFile(join(checkout, "index.html"), source);
        await page.keyboard.press("Escape");
        await editor(page).locator(".monaco-editor.focused").waitFor();
        await page.keyboard.press("End");
        await page.keyboard.insertText("<!--下書き-->");
        await begin(page, title);
        await moved.click();
        await results
          .getByRole("alert")
          .filter({ hasText: "編集中のファイルを保存" })
          .waitFor();
        await line(page, "下書き").waitFor();
        assert.equal(
          await readFile(join(checkout, "index.html"), "utf8"),
          source,
        );
        await page.keyboard.press("Escape");
        await page.keyboard.press("Control+z");
        await page.getByText("保存済み", { exact: true }).waitFor();
        await begin(page, title);
        await moved.click();
        const registration = line(page, '.controller("OrderController"');
        await registration.waitFor();
        await editor(page).locator(".monaco-editor.focused").waitFor();
        await page.keyboard.insertText("/* 到着 */");
        await registration.filter({ hasText: "到着" }).waitFor();
        assert.match(
          await registration.innerText(),
          /^\/\*\s到着\s\*\/angular/,
        );
        await page.close();

        const english = await open("en", 900);
        await filterActions(english, "en");
        const englishResults = await begin(
          english,
          "Find AngularJS controller registrations",
        );
        const alternateButton = englishResults.getByRole("button", {
          name: `${alternatePath}:1:1`,
        });
        await alternateButton.waitFor();
        const widths = await englishResults.evaluate((panel) => [
          panel.scrollWidth,
          panel.clientWidth,
        ]);
        if (screenshots)
          await english.screenshot({ path: `${screenshots}-en.png` });
        assert.equal(widths[0], widths[1]);
        const englishPaths = await englishResults
          .getByRole("listitem")
          .allTextContents();
        const alternateIndex = englishPaths.indexOf(`${alternatePath}:1:1`);
        assert.ok(alternateIndex >= 0);
        for (let tabs = 0; tabs < 3 + alternateIndex; tabs++)
          await english.keyboard.press("Tab");
        assert.ok(
          await alternateButton.evaluate(
            (button) => document.activeElement === button,
          ),
        );
        await english.keyboard.press("Enter");
        await line(english, "AdminOrder").waitFor();
        await editor(english).locator(".monaco-editor.focused").waitFor();
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      if (previousWorktrees === undefined) delete process.env.ADE_WORKTREES;
      else process.env.ADE_WORKTREES = previousWorktrees;
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
