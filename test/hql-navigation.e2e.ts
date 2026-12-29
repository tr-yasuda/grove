import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  hqlEntityJava,
  hqlEntityPath,
  hqlQueriesJava,
  hqlQueriesPath,
} from "./fixtures/hqlNavigation.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

test(
  "名前付き HQL の Java 宣言を開き、重複の追加・編集・セッション切替後は古い候補を開かない",
  {
    timeout: 60_000,
    skip: jdkCompilerAvailable()
      ? false
      : "JDK 17 以降の jdk.compiler が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-hql-browser-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      for (const [path, source] of [
        [hqlQueriesPath, hqlQueriesJava],
        [hqlEntityPath, hqlEntityJava],
      ]) {
        await mkdir(dirname(join(repository, path)), { recursive: true });
        await writeFile(join(repository, path), source);
      }
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "Initial");
      const session = await service.create(repository, "Catalog");
      const other = await service.create(repository, "Another catalog");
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
      const browser = await launchChromium();
      try {
        const screenshots = process.env.GROVE_HQL_SCREENSHOTS;
        const errors: string[] = [];
        async function searchIn(locale: "ja" | "en", width: number) {
          const page = await browser.newPage({
            viewport: { width, height: 760 },
          });
          page.setDefaultTimeout(10_000);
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
            { id: session.id, path: hqlQueriesPath, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const editor = page.locator('.gc-file-host[aria-busy="false"]');
          const annotation = editor
            .locator(".view-line")
            .filter({ hasText: /@NamedQuery/u });
          await annotation.waitFor();
          const title = locale === "ja" ? "JPA の宣言" : "JPA declarations";
          const opener = page.getByRole("button", { name: title });
          await opener.click();
          const panel = page.getByRole("region", { name: title });
          const search = panel.getByRole("button", {
            name:
              locale === "ja"
                ? "名前付き HQL の宣言先を調べる"
                : "Find named HQL declarations",
          });
          await search.click();
          await panel.getByText(/Book\.search/u).waitFor();
          return { page, editor, annotation, opener, panel, search };
        }

        const japanese = await searchIn("ja", 1320);
        if (screenshots)
          await japanese.page.screenshot({ path: `${screenshots}-ja.png` });
        await japanese.panel
          .getByRole("button", {
            name: /CatalogBook.*Book\.java.*8 行/u,
          })
          .click();
        await japanese.editor
          .locator(".line-numbers.active-line-number")
          .filter({ hasText: /^8$/u })
          .waitFor();
        await japanese.editor
          .locator(".view-line")
          .filter({ hasText: "public class Book {" })
          .waitFor();
        await japanese.editor.locator(".monaco-editor.focused").waitFor();
        await japanese.page.close();

        const english = await searchIn("en", 960);
        const attribute = english.panel.getByRole("button", {
          name: /title.*Book\.java.*line 11/u,
        });
        await attribute.waitFor();
        if (screenshots)
          await english.page.screenshot({ path: `${screenshots}-en.png` });
        const duplicate = join(
          session.cwd,
          "catalog/src/main/java/other/Book.java",
        );
        await mkdir(dirname(duplicate), { recursive: true });
        await writeFile(
          duplicate,
          hqlEntityJava.replace("package shop;", "package other;"),
        );
        await attribute.click();
        await english.panel
          .getByRole("alert")
          .getByText(/Find named HQL declarations again/u)
          .waitFor();
        await english.annotation.waitFor();
        await english.search.click();
        await english.panel
          .getByText(/No named HQL declarations could be matched/u)
          .waitFor();
        await rm(duplicate);
        await english.search.click();
        await attribute.waitFor();

        await english.annotation.click();
        await english.page.keyboard.press("Home");
        await english.page.keyboard.insertText("/* draft */ ");
        await english.panel.waitFor({ state: "detached" });
        await english.opener.click();
        await english.search.click();
        await attribute.click();
        await english.panel
          .getByRole("alert")
          .getByText("Save the current file, then search again.")
          .waitFor();
        assert.equal(
          await service.api.read(session.id, hqlQueriesPath),
          hqlQueriesJava,
        );
        await english.page
          .getByRole("button", { name: "Save", exact: true })
          .click();
        await english.page.getByText("Saved", { exact: true }).waitFor();
        await english.search.click();
        await attribute.click();
        await english.editor
          .locator(".line-numbers.active-line-number")
          .filter({ hasText: /^11$/u })
          .waitFor();
        await english.editor
          .locator(".view-line")
          .filter({ hasText: "String title;" })
          .waitFor();

        await english.page.close();

        const switching = await searchIn("en", 960);
        const otherSession = switching.page
          .getByRole("region", { name: "Session list" })
          .getByRole("button", { name: /^Another catalog/u });
        await otherSession.click();
        await otherSession
          .and(switching.page.locator('[aria-current="true"]'))
          .waitFor();
        await switching.panel.waitFor({ state: "detached" });
        assert.equal(
          await service.api.read(other.id, hqlQueriesPath),
          hqlQueriesJava,
        );
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
