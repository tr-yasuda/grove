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

const source = "example.txt";
const target = "target.txt";
const short = "short.txt";
const move = "move.txt";
const sourceText = "確定one\nskipped\nthree\n";
const targetText = "alpha\nuntouched\ngamma\n";
const screenshots = process.env.GROVE_EDIT_MACRO_SCREENSHOTS;

test("編集マクロの記録、別ファイルでの再生、再読込と削除を確認する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-edit-macros-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  try {
    const repo = join(scratch, "repo");
    await mkdir(repo);
    await writeFile(join(repo, source), sourceText);
    await writeFile(join(repo, target), targetText);
    await writeFile(join(repo, short), "only\n");
    await writeFile(join(repo, move), "A\nB\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "初期版");
    const session = await service.api.create(repo, "繰り返し編集");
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
      for (const locale of ["ja", "en"] as const) {
        const ja = locale === "ja";
        const page = await browser.newPage({
          viewport: { width: ja ? 1280 : 800, height: 800 },
        });
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, method, args),
        );
        await page.addInitScript(
          ({ locale, session, source }) => {
            localStorage.setItem("grove.locale", locale);
            if (!localStorage.getItem("current")) {
              localStorage.setItem("current", JSON.stringify(session));
              localStorage.setItem("selected", JSON.stringify(source));
              localStorage.setItem("editing", "true");
            }
            window.grove = {
              invoke: (method, ...args) => window.invoke(method, ...args),
              on: () => () => {},
            };
          },
          { locale, session: session.id, source },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);

        const host = page.locator('.gc-file-host[aria-busy="false"]');
        const lines = host.locator(".view-line");
        const macroLabel = ja ? "編集マクロ" : "Edit macros";
        const macroName = ja ? "離れた行に印を付ける" : "Mark two lines";
        const macros = page.getByRole("button", {
          name: macroLabel,
          exact: true,
        });
        const panel = page.getByRole("region", {
          name: macroLabel,
          exact: true,
        });
        const play = panel.getByRole("button", {
          name: ja ? `${macroName} を再生` : `Play ${macroName}`,
          exact: true,
        });
        const files = page.getByRole("region", {
          name: ja ? "ファイル一覧" : "Files",
          exact: true,
        });
        const openFile = (name: string) =>
          files.getByRole("button", { name, exact: true }).click();
        const start = panel.getByRole("button", {
          name: ja ? "記録を開始" : "Start recording",
          exact: true,
        });
        const stop = panel.getByRole("button", {
          name: ja ? "記録を停止" : "Stop recording",
          exact: true,
        });

        await lines.first().filter({ hasText: "one" }).click();
        await page.keyboard.press("ControlOrMeta+Home");
        await macros.press("Enter");
        await start.press("Enter");
        await host.locator(":focus").first().waitFor({ state: "attached" });
        await page.keyboard.insertText("> ");
        const mark = ja ? "> 確定" : "> ";
        if (ja) {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.imeSetComposition", {
            text: "こうほ",
            selectionStart: 3,
            selectionEnd: 3,
          });
          await host
            .and(page.locator('[data-editor-composing="true"]'))
            .waitFor();
          await cdp.send("Input.insertText", { text: "確定" });
          await host
            .and(page.locator('[data-editor-composing="true"]'))
            .waitFor({ state: "hidden" });
          await cdp.detach();
        }
        await lines
          .first()
          .filter({ hasText: `${mark}確定one` })
          .waitFor();
        await lines.nth(2).click();
        await page.keyboard.press("Home");
        await page.keyboard.insertText("> ");
        const actions = page.getByRole("button", {
          name: ja ? "このファイルの操作" : "Actions for this file",
          exact: true,
        });
        const search = page.getByRole("searchbox", {
          name: ja ? "ファイルの操作を検索" : "Search file actions",
        });
        await actions.click();
        await search.fill("Bookmark");
        await macros.waitFor({ state: "hidden" });
        const recording = page.getByText(ja ? "記録中" : "Recording", {
          exact: true,
        });
        await recording.waitFor();
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, "recording-" + locale + ".png"),
          });
        await stop.press("Enter");
        await recording.waitFor({ state: "hidden" });
        const name = panel.getByRole("textbox", {
          name: ja ? "マクロ名" : "Macro name",
        });
        assert(
          await name.evaluate((input) => input === document.activeElement),
        );
        if (ja) {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.imeSetComposition", {
            text: "こうほ",
            selectionStart: 3,
            selectionEnd: 3,
          });
          await name.press("Enter");
          assert.equal(await name.count(), 1);
          assert.equal(
            await page.evaluate(() =>
              localStorage.getItem("grove.editor.editMacros"),
            ),
            null,
          );
          await cdp.send("Input.insertText", { text: macroName });
          await cdp.detach();
          assert.equal(await name.inputValue(), macroName);
        } else await name.fill(macroName);
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `naming-${locale}.png`),
          });
        await name.press("Enter");
        await play.waitFor();
        assert(
          await search.evaluate((input) => input === document.activeElement),
        );
        await actions.click();
        if (ja) {
          const savedMacro = await page.evaluate(() =>
            localStorage.getItem("grove.editor.editMacros"),
          );
          assert(savedMacro !== null);
          assert(savedMacro.includes("確定"));
          assert(!savedMacro.includes("こうほ"));
        }
        // The recording does not save the edits made during recording.
        assert.equal(
          await readFile(join(session.cwd, source), "utf8"),
          sourceText,
        );
        await page
          .getByRole("button", { name: ja ? "保存" : "Save", exact: true })
          .click();
        await page
          .getByText(ja ? "保存済み" : "Saved", { exact: true })
          .waitFor();

        await openFile(short);
        await lines
          .first()
          .filter({ hasText: /^only$/u })
          .waitFor();
        await macros.click();
        await play.click();
        await panel
          .getByText(ja ? /本文は変わっていません/ : /editor text is unchanged/)
          .waitFor();
        await lines
          .first()
          .filter({ hasText: /^only$/u })
          .waitFor();

        await openFile(target);
        await lines
          .first()
          .filter({ hasText: /^alpha$/u })
          .click();
        await page.keyboard.press("ControlOrMeta+Home");
        await macros.click();
        await play.press("Enter");
        await lines
          .first()
          .filter({ hasText: `${mark}alpha` })
          .waitFor();
        await lines
          .nth(1)
          .filter({ hasText: /^untouched$/u })
          .waitFor();
        await lines.nth(2).filter({ hasText: "> gamma" }).waitFor();
        assert.equal(
          await readFile(join(session.cwd, target), "utf8"),
          targetText,
        );
        assert(
          await host.evaluate((element) =>
            element.contains(document.activeElement),
          ),
        );
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `played-${locale}.png`),
          });
        await page.keyboard.press("ControlOrMeta+z");
        await lines
          .first()
          .filter({ hasText: /^alpha$/u })
          .waitFor();
        await lines
          .nth(2)
          .filter({ hasText: /^gamma$/u })
          .waitFor();

        await openFile(move);
        await lines.first().filter({ hasText: /^A$/u }).click();
        await page.keyboard.press("ControlOrMeta+Home");
        await macros.press("Enter");
        await start.press("Enter");
        await page.keyboard.press("Alt+ArrowDown");
        await lines.first().filter({ hasText: /^B$/u }).waitFor();
        await lines.nth(1).filter({ hasText: /^A$/u }).waitFor();
        await panel
          .getByText(
            ja ? /記録できない編集操作/ : /An edit could not be recorded/,
          )
          .waitFor();
        assert.equal(await stop.count(), 0);
        assert.equal(await name.count(), 0);
        const library = await page.evaluate(() =>
          localStorage.getItem("grove.editor.editMacros"),
        );
        assert(library !== null);
        assert(library.includes(macroName));
        assert(!library.includes("B\\n"));
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `blocked-${locale}.png`),
          });
        await page.keyboard.press("ControlOrMeta+z");
        await lines.first().filter({ hasText: /^A$/u }).waitFor();
        await lines.nth(1).filter({ hasText: /^B$/u }).waitFor();
        assert.equal(await readFile(join(session.cwd, move), "utf8"), "A\nB\n");
        await openFile(target);

        await page.reload();
        await macros.waitFor();
        await macros.click();
        await play.waitFor();
        await panel
          .getByRole("button", {
            name: ja ? `${macroName} を削除` : `Delete ${macroName}`,
            exact: true,
          })
          .click();
        await panel
          .getByRole("button", {
            name: ja ? "マクロを削除" : "Delete macro",
            exact: true,
          })
          .click();
        await play.waitFor({ state: "hidden" });
        await page.reload();
        await macros.click();
        assert.equal(await play.count(), 0);
        assert.deepEqual(errors, []);
        await page.context().close();
        // Each locale records against the same initial worktree content.
        await writeFile(join(session.cwd, source), sourceText);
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
