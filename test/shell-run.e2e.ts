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
import { join } from "node:path";
import { test } from "node:test";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "scripts/集計 report.sh";
const source = [
  "#!/usr/bin/env bash",
  'printf "started\\n" >> run-count',
  'printf "%s\\n" "$$" > run-pid',
  'printf "args <%s><%s>\\n" "$1" "$2"',
  'printf "sample error\\n" >&2',
  'if [ "$1" = wait ]; then sleep 30; fi',
  "exit 7",
  "",
].join("\n");

test("保存済みのシェルスクリプトを確認して実行し、失敗・停止・保存版の変更を確認する", async () => {
  const scratch = await mkdtemp(
    join(await realpath(tmpdir()), "grove-shell-browser-"),
  );
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "grove.sqlite"), () => {});
  let browser: Browser | undefined;
  try {
    browser = await launchChromium();
    const repo = join(scratch, "repository");
    await mkdir(join(repo, "scripts"), { recursive: true });
    await writeFile(join(repo, path), source);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "base");

    const screenshot = process.env.GROVE_SHELL_RUN_SCREENSHOTS;
    const errors: string[] = [];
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

    for (const locale of ["ja", "en"] as const) {
      const text = (ja: string, en: string) => (locale === "ja" ? ja : en);
      const session = await service.api.create(repo, "Shell");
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

      const title = text("シェルスクリプトを実行", "Run shell script");
      const launcher = page.getByRole("button", { name: title, exact: true });
      const dialog = page.getByRole("dialog", { name: title });
      const argumentsInput = dialog.getByLabel(
        text("引数（JSON 配列）", "Arguments (JSON array)"),
      );
      const review = dialog.getByRole("button", {
        name: text("実行内容を確認", "Review launch"),
        exact: true,
      });
      const start = dialog.getByRole("button", {
        name: text("実行を開始", "Start shell script"),
        exact: true,
      });
      const panel = page.getByRole("region", {
        name: text("シェルスクリプトの実行", "Shell script run"),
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

      async function confirm(args: string[]) {
        await launcher.focus();
        await page.keyboard.press("Enter");
        await argumentsInput.fill(JSON.stringify(args));
        await review.click();
        await dialog.getByText(session.cwd, { exact: true }).waitFor();
        await dialog.getByText(path, { exact: true }).waitFor();
        await dialog.getByText("bash", { exact: true }).waitFor();
        await dialog.getByText(/\/bash$/).waitFor();
        const argumentPreview = dialog.getByText(JSON.stringify(args), {
          exact: true,
        });
        await argumentPreview.waitFor();
        assert.equal(
          await argumentPreview.evaluate(
            (element) => getComputedStyle(element).whiteSpace,
          ),
          "pre-wrap",
        );
        assert(
          await dialog
            .locator("form")
            .evaluate((form) => form.scrollWidth <= form.clientWidth + 1),
        );
      }

      const actions = page.getByRole("button", {
        name: text("このファイルの操作", "Actions for this file"),
        exact: true,
      });
      await actions.click();
      const search = page.getByRole("searchbox", {
        name: text("ファイルの操作を検索", "Search file actions"),
      });
      await search.fill("Node.js");
      await launcher.waitFor({ state: "hidden" });
      await search.fill(text("Run shell script", "シェルスクリプトを実行"));
      await launcher.waitFor();
      if (screenshot)
        await page.screenshot({ path: `${screenshot}-${locale}-actions.png` });
      await confirm(["two  words", ""]);
      assert.equal(await dialog.getByRole("combobox").count(), 0);
      assert.equal(service.api.nodeRunState(session.id), undefined);
      await assert.rejects(readFile(join(session.cwd, "run-count")), {
        code: "ENOENT",
      });
      if (screenshot)
        await page.screenshot({ path: `${screenshot}-${locale}-confirm.png` });

      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert(
        await launcher.evaluate(
          (element) => document.activeElement === element,
        ),
      );
      assert.equal(service.api.nodeRunState(session.id), undefined);

      await actions.click();
      await confirm(["two  words", ""]);
      await start.click();
      await panel
        .getByText(text("終了コード 7", "Exit code 7"), { exact: true })
        .waitFor();
      const stdout = panel.getByRole("region", {
        name: text("標準出力", "Standard output"),
        exact: true,
      });
      await stdout.getByText("args <two words><>", { exact: true }).waitFor();
      assert.equal(
        await stdout.locator("pre").textContent(),
        "args <two  words><>\n",
      );
      const stderr = panel.getByRole("region", {
        name: text("標準エラー", "Standard error"),
        exact: true,
      });
      await stderr.getByText("sample error", { exact: true }).waitFor();
      if (screenshot)
        await page.screenshot({ path: `${screenshot}-${locale}-result.png` });

      await confirm(["wait", ""]);
      await start.click();
      await stdout.getByText("args <wait><>", { exact: true }).waitFor();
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
      assert((await currentRun.innerText()).includes(text("シェル", "Shell")));
      await currentRun.press("Enter");
      await runningPrograms.waitFor({ state: "hidden" });
      await panel.and(page.locator(":focus")).waitFor();
      const pid = Number(await readFile(join(session.cwd, "run-pid"), "utf8"));
      assert(pid > 1);
      const kill = process.kill;
      let denied = false;
      process.kill = (target, signal) => {
        if (target === -pid && signal === "SIGKILL" && !denied) {
          denied = true;
          throw Object.assign(new Error("停止を拒否"), { code: "EPERM" });
        }
        return kill(target, signal);
      };
      try {
        await panel
          .getByRole("button", { name: text("停止", "Stop"), exact: true })
          .click();
        await panel
          .getByRole("alert")
          .getByText(
            text(
              "プロセスグループの終了を確認できませんでした。",
              "Grove could not confirm that the process group stopped.",
            ),
            { exact: true },
          )
          .waitFor();
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}-retry.png` });
        await panel
          .getByRole("button", {
            name: text("停止を再試行", "Retry stop"),
            exact: true,
          })
          .click();
      } finally {
        process.kill = kill;
      }
      await panel
        .getByText(text("停止しました", "Stopped"), { exact: true })
        .waitFor();
      assert.equal(
        await readFile(join(session.cwd, "run-count"), "utf8"),
        "started\nstarted\n",
      );

      await confirm([]);
      await writeFile(join(session.cwd, path), "printf unexpected > changed\n");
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
        await page.screenshot({ path: `${screenshot}-${locale}-changed.png` });

      await page.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
