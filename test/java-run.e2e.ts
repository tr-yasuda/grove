import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  javaDebugSource,
  javaRunJdkAvailable,
  javaRunPath,
} from "./fixtures/javaRun.ts";

test(
  "保存済み Java を起動し、JDI の停止点で変数を調べて終了まで進める",
  {
    skip: javaRunJdkAvailable()
      ? false
      : "JDK 17 以降のコンパイラーと JDI が必要です。",
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "grove-java-browser-"));
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const browser = await launchChromium();
    try {
      const repo = join(scratch, "repo");
      await mkdir(join(repo, "src/example"), { recursive: true });
      await writeFile(join(repo, javaRunPath), javaDebugSource);
      const nested = "sample-project/".repeat(7);
      await mkdir(join(repo, nested, "src/example"), { recursive: true });
      await writeFile(join(repo, nested, javaRunPath), javaDebugSource);
      await writeFile(join(repo, "notes.txt"), "別のファイル\n");
      const nodeSource = 'console.log("output\\n".repeat(80));';
      await writeFile(join(repo, "before.js"), nodeSource);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo });
      git("init", "-q");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", "base");
      const screenshot = process.env.GROVE_JAVA_RUN_SCREENSHOTS;
      const errors: string[] = [];
      for (const locale of ["ja", "en"] as const) {
        const session = await service.create(repo, "Java");
        const ja = locale === "ja";
        const text = (japanese: string, english: string) =>
          ja ? japanese : english;
        if (!ja) {
          const preview = await service.api.prepareNodeRun(
            session.id,
            "before.js",
            {
              args: [],
              mode: "run",
              version: fileTextVersion(nodeSource),
              breakpoints: [],
            },
          );
          assert(preview.kind === "ready");
          assert.equal(
            service.api.startNodeRun(session.id, preview.token).kind,
            "started",
          );
        }
        const page = await browser.newPage({
          viewport: { width: ja ? 1440 : 940, height: 790 },
        });
        page.setDefaultTimeout(24_000);
        page.on("pageerror", (error) => errors.push(error.message));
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
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, operation, args),
        );
        await page.addInitScript(
          ({ language, id, path }) => {
            localStorage.setItem("grove.locale", language);
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("editing", "true");
            localStorage.setItem("selected", JSON.stringify(path));
            Reflect.set(window, "grove", {
              invoke: Reflect.get(window, "invoke"),
              on: () => () => {},
            });
          },
          {
            language: locale,
            id: session.id,
            path: ja ? javaRunPath : nested + javaRunPath,
          },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const previousRun = page.getByRole("region", {
          name: "Node.js run",
          exact: true,
        });
        if (!ja)
          await previousRun
            .getByRole("button", { name: "Close run result" })
            .waitFor();
        const title = text("Java を実行またはデバッグ", "Run or debug Java");
        const run = page
          .getByRole("button", { name: title, exact: true })
          .and(page.locator("button:enabled"));
        await run.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", { name: title });
        await dialog.getByLabel(text("モード", "Mode")).selectOption("debug");
        await dialog
          .getByLabel(text("引数（JSON 配列）", "Arguments (JSON array)"))
          .fill('["two words", ""]');
        await dialog
          .getByLabel(text("停止点の行番号", "Breakpoint lines"))
          .fill("7, 1000");
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-settings.png`,
          });
        await dialog
          .getByRole("button", {
            name: text("実行内容を確認", "Review launch"),
          })
          .click();
        await dialog.getByText(session.cwd, { exact: true }).waitFor();
        await dialog.getByText('["two words",""]', { exact: true }).waitFor();
        assert.equal(service.api.javaRunState(session.id), undefined);
        await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
          code: "ENOENT",
        });
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-confirm.png`,
          });
        const fit = await dialog.locator("form").evaluate((form) => ({
          width: form.clientWidth,
          scroll: form.scrollWidth,
          whiteSpace: getComputedStyle(form).whiteSpace,
          children: [...form.children].map((child) => [
            child.tagName,
            child.clientWidth,
            child.scrollWidth,
          ]),
        }));
        assert.equal(fit.whiteSpace, "normal");
        assert(fit.scroll <= fit.width + 1, JSON.stringify(fit));
        await dialog
          .getByRole("button", { name: text("実行を開始", "Start Java") })
          .click();
        const panel = page.getByRole("region", {
          name: text("Java の実行", "Java run"),
          exact: true,
        });
        await panel
          .getByText(text("一時停止中", "Paused"), { exact: true })
          .waitFor();
        if (!ja) {
          await page.setViewportSize({ width: 940, height: 640 });
          if (screenshot)
            await page.screenshot({ path: `${screenshot}-both.png` });
          const height = await page
            .locator(".gc-file-host")
            .evaluate((el) => el.getBoundingClientRect().height);
          assert(
            height >= 140,
            `停止中のソースを表示する高さが ${height}px です`,
          );
          await page.setViewportSize({ width: 940, height: 450 });
          await panel
            .getByRole("button", { name: "Resume", exact: true })
            .click({ trial: true, timeout: 3000 });
          if (screenshot)
            await page.screenshot({ path: `${screenshot}-controls.png` });
          await panel.getByRole("button", { name: "Go to line 7" }).click();
          await previousRun
            .getByRole("button", { name: "Close run result" })
            .click();
          await page.setViewportSize({ width: 940, height: 790 });
        }
        const stack = panel.getByRole("region", {
          name: text("コールスタック", "Call stack"),
        });
        const variables = panel.getByRole("region", {
          name: text("ローカル変数", "Local variables"),
        });
        await stack
          .getByRole("button", { name: /Example\.main.*Example\.java:7/ })
          .waitFor();
        await variables.getByText("input", { exact: true }).waitFor();
        await variables.getByText("7", { exact: true }).waitFor();
        await panel
          .getByRole("button", { name: text("7 行へ移動", "Go to line 7") })
          .click();
        await page.waitForFunction(() => {
          const editor = document.querySelector(".gc-file-host");
          const cursor = editor?.querySelector(".cursors-layer .cursor");
          const line = [...(editor?.querySelectorAll(".view-line") ?? [])].find(
            (candidate) =>
              candidate.textContent
                ?.replaceAll("\u00a0", " ")
                .includes("int result = calculate(input);"),
          );
          return !!(
            cursor &&
            line &&
            editor?.contains(document.activeElement) &&
            Math.abs(
              cursor.getBoundingClientRect().top -
                line.getBoundingClientRect().top,
            ) < 3
          );
        });
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}-paused.png` });
        const stepInto = panel.getByRole("button", {
          name: text("ステップイン", "Step into"),
        });
        await stepInto.focus();
        await page.keyboard.press("Enter");
        await stack
          .getByRole("button", { name: /Example\.calculate.*Example\.java:12/ })
          .waitFor();
        assert(
          await stepInto.evaluate(
            (button) => button === document.activeElement,
          ),
        );
        await stack
          .getByRole("button", { name: /Example\.main.*Example\.java:7/ })
          .click();
        await variables.getByText("input", { exact: true }).waitFor();
        await panel
          .getByRole("button", { name: text("ステップオーバー", "Step over") })
          .click();
        await stack
          .getByRole("button", { name: /Example\.calculate.*Example\.java:13/ })
          .waitFor();
        await variables.getByText("doubled", { exact: true }).waitFor();
        await variables.getByText("14", { exact: true }).waitFor();
        await panel
          .getByRole("button", { name: text("ステップアウト", "Step out") })
          .click();
        await stack
          .getByRole("button", { name: /Example\.calculate/ })
          .waitFor({ state: "hidden" });
        await stack.getByRole("button", { name: /Example\.main/ }).waitFor();
        const resume = panel.getByRole("button", {
          name: text("再開", "Resume"),
        });
        await resume.click();
        await panel
          .getByText(text("終了コード 0", "Exit code 0"), { exact: true })
          .waitFor();
        await panel.getByText("15:two words|", { exact: true }).waitFor();
        assert.equal(
          await readFile(join(session.cwd, "observed.txt"), "utf8"),
          "15",
        );
        assert(
          await panel.evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
        );
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-finished.png`,
          });
        await page.close();
      }
      assert.deepEqual(errors, []);
      process.stdout.write(
        "保存済み Java の起動、JDI の停止点とステップ、変数、終了の操作を日英で確認しました。\n",
      );
    } finally {
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
