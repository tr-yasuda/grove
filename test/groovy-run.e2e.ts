import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { test } from "node:test";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "scripts/集計 report.groovy";
const source = [
  "#!/usr/bin/env groovy",
  "assert System.in.read() == -1",
  "class DefinedInScript {}",
  "assert Thread.currentThread().contextClassLoader.loadClass('DefinedInScript') == DefinedInScript",
  "assert new Throwable().stackTrace.any { it.fileName == '集計 report.groovy' }",
  'new File("run-count").append("started\\n")',
  "println \"args <${args.join('><')}>\"",
  'System.err.println("補足 🍃")',
  'if (args[0] == "wait") {',
  '  def child = new ProcessBuilder("sleep", "30").start()',
  '  new File("child-pid").text = child.pid().toString()',
  '  println "waiting"',
  "  child.waitFor()",
  "}",
  "System.exit(7)",
  "",
].join("\n");

const groovy = process.env.GROVE_TEST_GROOVY;

test(
  "保存済みの Groovy を確認して実行し、引数、出力、停止、保存版の変更を確認する",
  {
    skip:
      (!groovy || process.platform !== "linux") &&
      "Linux と JDK を用意し、GROVE_TEST_GROOVY に groovy の絶対パスを指定してください。",
  },
  async () => {
    assert(groovy && isAbsolute(groovy));
    const executable = resolve(groovy);
    process.env.PATH = dirname(executable) + delimiter + process.env.PATH;
    process.env.LC_ALL = "C";
    process.env.LANG = "C";
    const scratch = await mkdtemp(
      join(await realpath(tmpdir()), "grove-groovy-browser-"),
    );
    process.env.ADE_WORKTREES = join(scratch, "trees");
    process.env.HOME = join(scratch, "home");
    const service = new Service(join(scratch, "grove.sqlite"), () => {});
    let browser: Browser | undefined;
    try {
      const home = process.env.HOME;
      const launches = join(home, "groovy-launches");
      await mkdir(join(home, ".groovy"), { recursive: true });
      await writeFile(
        join(home, ".groovy", "startup"),
        'printf "." >> "$HOME/groovy-launches"\n',
      );
      await writeFile(launches, "");
      let launchCount = 0;
      browser = await launchChromium();
      const repo = join(scratch, "repository");
      await mkdir(join(repo, "scripts"), { recursive: true });
      await writeFile(join(repo, path), source);
      await writeFile(join(repo, "args.txt"), "unexpected expansion\n");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "base");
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
      const screenshot = process.env.GROVE_GROOVY_RUN_SCREENSHOTS;
      const errors: string[] = [];
      for (const locale of ["ja", "en"] as const) {
        const text = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const session = await service.api.create(repo, "Groovy");
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1400 : 940, height: 760 },
        });
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, operation, args),
        );
        await page.addInitScript(
          ({ id, file, language }) => {
            localStorage.setItem("grove.locale", language);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(file));
            Reflect.set(window, "grove", {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            });
          },
          { id: session.id, file: path, language: locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        await page.locator('.gc-file-host[aria-busy="false"]').waitFor();

        const title = text("Groovy スクリプトを実行", "Run Groovy script");
        const launcher = page.getByRole("button", { name: title, exact: true });
        const actions = page.getByRole("button", {
          name: text("このファイルの操作", "Actions for this file"),
          exact: true,
        });
        await launcher.and(page.locator(":enabled")).waitFor();
        const editor = page.locator(".gc-file-host .monaco-editor").first();
        await editor.locator(".view-line").first().click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" draft");
        await launcher.and(page.locator(":disabled")).waitFor();
        await page.keyboard.press("ControlOrMeta+z");
        await launcher.and(page.locator(":enabled")).waitFor();

        await actions.click();
        const search = page.getByRole("searchbox", {
          name: text("ファイルの操作を検索", "Search file actions"),
        });
        await search.fill("Node.js");
        await launcher.waitFor({ state: "hidden" });
        await search.fill(title);
        await launcher.waitFor();
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-actions.png`,
          });
        const dialog = page.getByRole("dialog", { name: title });
        const start = dialog.getByRole("button", {
          name: text("実行を開始", "Start Groovy script"),
          exact: true,
        });
        async function confirm(args: string[]) {
          await launcher.focus();
          await page.keyboard.press("Enter");
          await dialog
            .getByLabel(text("引数（JSON 配列）", "Arguments (JSON array)"))
            .fill(JSON.stringify(args));
          await dialog
            .getByRole("button", {
              name: text("実行内容を確認", "Review launch"),
              exact: true,
            })
            .click();
          for (const detail of [
            session.cwd,
            path,
            "groovy",
            executable,
            JSON.stringify(args),
          ]) {
            await dialog.getByText(detail, { exact: true }).waitFor();
          }
          assert.equal(await dialog.getByRole("combobox").count(), 0);
          assert.equal(
            await dialog
              .getByText(JSON.stringify(args), { exact: true })
              .evaluate(
                (value) => getComputedStyle(value).fontVariantLigatures,
              ),
            "none",
          );
          assert(
            await dialog
              .locator("form")
              .evaluate((form) => form.scrollWidth <= form.clientWidth + 1),
          );
        }

        const args = [
          "two  words",
          "",
          "@args.txt",
          "@@args.txt",
          "@",
          "--version",
          "緑 🍃",
          'a"b\\c',
          "line\nbreak",
        ];
        await confirm(args);
        assert.equal(await readFile(launches, "utf8"), ".".repeat(launchCount));
        assert.equal(service.api.nodeRunState(session.id), undefined);
        await assert.rejects(readFile(join(session.cwd, "run-count")), {
          code: "ENOENT",
        });
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-confirm.png`,
          });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert(
          await launcher.evaluate(
            (button) => button === document.activeElement,
          ),
        );
        assert.equal(service.api.nodeRunState(session.id), undefined);
        await actions.click();

        await confirm(args);
        await start.click();
        const panel = page.getByRole("region", {
          name: text("Groovy スクリプトの実行", "Groovy script run"),
          exact: true,
        });
        await panel
          .getByText(text("終了コード 7", "Exit code 7"), { exact: true })
          .waitFor();
        const stdout = panel.getByRole("region", {
          name: text("標準出力", "Standard output"),
        });
        const stderr = panel.getByRole("region", {
          name: text("標準エラー", "Standard error"),
        });
        assert.equal(
          await stdout.locator("pre").textContent(),
          'args <two  words><><@args.txt><@@args.txt><@><--version><緑 🍃><a"b\\c><line\nbreak>\n',
        );
        assert.equal(await stderr.locator("pre").textContent(), "補足 🍃\n");
        assert.equal(
          await stdout
            .locator("pre")
            .evaluate(
              (output) => getComputedStyle(output).fontVariantLigatures,
            ),
          "none",
        );
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}-result.png` });

        await confirm(["wait"]);
        await start.click();
        await stdout.getByText("waiting", { exact: false }).waitFor();
        const runningProgramsTitle = text("実行とデバッグ", "Run and debug");
        await page
          .getByRole("button", { name: runningProgramsTitle, exact: true })
          .click();
        const runningPrograms = page.getByRole("dialog", {
          name: runningProgramsTitle,
        });
        const currentRun = runningPrograms.getByRole("button").filter({
          hasText: path,
        });
        await currentRun.getByText(session.cwd, { exact: true }).waitFor();
        await currentRun
          .getByText(text("実行中", "Running"), { exact: true })
          .waitFor();
        assert((await currentRun.innerText()).includes("Groovy"));
        await currentRun.press("Enter");
        await runningPrograms.waitFor({ state: "hidden" });
        await panel.and(page.locator(":focus")).waitFor();
        const pid = Number(
          await readFile(join(session.cwd, "child-pid"), "utf8"),
        );
        assert(pid > 1);
        process.kill(pid, 0);
        await panel
          .getByRole("button", { name: text("停止", "Stop"), exact: true })
          .click();
        await panel
          .getByText(text("停止しました", "Stopped"), { exact: true })
          .waitFor();
        const childStat = await readFile(`/proc/${pid}/stat`, "utf8").catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
            return "";
          },
        );
        if (childStat)
          assert.match(
            childStat.slice(childStat.lastIndexOf(")") + 2),
            /^[ZX] /,
          );
        assert.equal(
          await readFile(join(session.cwd, "run-count"), "utf8"),
          "started\nstarted\n",
        );
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-stopped.png`,
          });

        await confirm([]);
        await writeFile(
          join(session.cwd, path),
          'new File("changed").text = "unexpected"\n',
        );
        await start.click();
        await panel
          .getByRole("alert")
          .getByText(
            text(
              "確認した作業ツリー、ファイル、実行ファイルの状態が変わりました。ファイルを開き直して再確認してください。",
              "The confirmed worktree, file or executable changed. Reopen the file and confirm a new run.",
            ),
            { exact: true },
          )
          .waitFor();
        await assert.rejects(readFile(join(session.cwd, "changed")), {
          code: "ENOENT",
        });
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-changed.png`,
          });
        launchCount += 2;
        assert.equal(await readFile(launches, "utf8"), ".".repeat(launchCount));
        await page.close();
      }
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      try {
        await service.shutdown();
      } finally {
        service.store.db.close();
        await rm(scratch, { recursive: true, force: true });
      }
    }
  },
);
