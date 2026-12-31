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
  "行ごとの変更者を改名前の版までたどり、ページを切り替えても下書きを保つ",
  { timeout: 60000 },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-line-authors-"));
    const repository = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      await mkdir(repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-qb", "main");
      git(...testGitIdentity, "commit", "--allow-empty", "-qm", "Start");
      git("switch", "-qc", "prices");
      const path = "rates.txt";
      const contents =
        [
          "Local",
          "rate = 20",
          "International",
          "rate = 20",
          ...Array.from({ length: 100 }, (_, i) => "section " + (i + 1)),
        ].join("\n") + "\n";
      await writeFile(
        join(repository, "料金表.txt"),
        contents.replace("rate = 20", "rate = 10"),
      );
      git("add", ".");
      git(
        ...testGitIdentity,
        "commit",
        "--author=Yuki <yuki@example.invalid>",
        "-qm",
        "Original prices",
      );
      const previous = git("rev-parse", "HEAD").toString().trim();
      git("switch", "-q", "main");
      git(...testGitIdentity, "merge", "--no-ff", "--no-commit", "prices");
      await writeFile(join(repository, "料金表.txt"), contents);
      git(
        ...testGitIdentity,
        "commit",
        "--author=Aoi <aoi@example.invalid>",
        "-qam",
        "Raise local rate",
      );
      git("mv", "料金表.txt", path);
      git(...testGitIdentity, "commit", "-qm", "Rename table");
      const screenshots = process.env.GROVE_AUTHORS_SCREENSHOTS;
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
            `Line authors ${locale}`,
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
          const label = (ja: string, en: string) => (japanese ? ja : en);
          const title = label("行ごとの変更者", "Line authors");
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
              .fill("line authors");
            await page
              .getByRole("button", { name: title, exact: true })
              .press("Enter");
          }
          await inspect();
          const dialog = page.getByRole("dialog", { name: title });
          const row = (number: number, name: string) =>
            dialog.getByRole("button", {
              name: label(
                number + "行目 " + name,
                "Line " + number + ", " + name,
              ),
              exact: true,
            });
          async function checkLayout() {
            const panel = await dialog.locator("section.dialog").boundingBox();
            const viewport = page.viewportSize();
            assert.ok(panel && viewport);
            assert.ok(
              panel.y >= 0 &&
                panel.y + panel.height <= viewport.height &&
                panel.x >= 0 &&
                panel.x + panel.width <= viewport.width,
              JSON.stringify(panel),
            );
            const author = dialog
              .getByRole("cell", { name: "Yuki", exact: true })
              .first();
            assert.equal(
              await author.evaluate((cell) => {
                const text = document.createRange();
                const name = document
                  .createTreeWalker(cell, NodeFilter.SHOW_TEXT)
                  .nextNode();
                if (!name) throw Error("変更者名がありません");
                text.selectNodeContents(name);
                return text.getClientRects().length;
              }),
              1,
            );
          }
          const active = row(2, "Aoi");
          await active.waitFor();
          assert.equal(await active.getAttribute("aria-pressed"), "true");
          await row(4, "Yuki").waitFor();
          await dialog.getByText("Raise local rate", { exact: true }).waitFor();
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-list.png",
            });
          await checkLayout();
          await dialog
            .getByRole("button", {
              name: label("コミットの差分を開く", "Open commit changes"),
            })
            .click();
          await dialog.getByText(previous, { exact: true }).waitFor();
          await dialog
            .locator(".original .view-line")
            .getByText("rate = 10")
            .first()
            .waitFor();
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-diff.png",
            });
          await dialog
            .getByRole("button", {
              name: label("行の一覧に戻る", "Back to lines"),
            })
            .click();
          await active.waitFor();
          assert.equal(await active.getAttribute("aria-pressed"), "true");
          const back = dialog.getByRole("button", {
            name: label("前に表示した版に戻る", "Back to previous view"),
          });
          await dialog
            .getByRole("button", {
              name: label(
                "変更時の版を開く",
                "Open revision that changed this line",
              ),
            })
            .click();
          await dialog.getByText("料金表.txt", { exact: true }).waitFor();
          assert.equal(await active.getAttribute("aria-pressed"), "true");
          await dialog
            .getByRole("button", {
              name: label("直前の版を開く", "Open preceding revision"),
            })
            .click();
          await row(2, "Yuki").waitFor();
          await dialog.getByText("rate = 10", { exact: true }).waitFor();
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-prior.png",
            });
          await back.click();
          await active.waitFor();
          await back.click();
          await dialog.getByText(path, { exact: true }).waitFor();
          assert.equal(
            await active.evaluate(
              (button) => button === document.activeElement,
            ),
            true,
          );
          await dialog
            .getByRole("button", { name: label("次のページ", "Next page") })
            .click();
          await row(101, "Yuki").waitFor();
          const jump = dialog.getByLabel(label("行番号", "Line number"), {
            exact: true,
          });
          await jump.fill("2");
          await jump.press("Enter");
          await active.waitFor();
          await checkLayout();
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await editor.locator(".monaco-editor.focused").waitFor();
          await page.keyboard.press("Control+Home");
          await page.keyboard.insertText("Draft");
          await page.keyboard.press("ArrowDown");
          await inspect();
          await dialog
            .getByText(
              japanese
                ? /編集中の本文とコミット済み/
                : /editor content differs/,
            )
            .waitFor();
          assert.equal(
            await row(1, "Yuki").getAttribute("aria-pressed"),
            "true",
          );
          if (screenshots)
            await page.screenshot({
              path: screenshots + "-" + locale + "-draft.png",
            });
          await checkLayout();
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await editor
            .locator(".view-line")
            .filter({ hasText: "DraftLocal" })
            .waitFor();
          assert.equal(
            await readFile(join(session.cwd, path), "utf8"),
            contents,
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
