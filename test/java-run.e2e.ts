import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright";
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

const debugAndExceptionSource = javaDebugSource
  .replace(
    "    int input = 7;",
    "    int input = 7; var samples = new Samples(); var list = demoList();",
  )
  .replace(
    "  }\n  static int calculate",
    `    if (args.length == 1 && args[0].equals("--fail")) throw new IllegalStateException("total: " + result);
    if (args.length == 1 && args[0].equals("--deep")) writeDeep();
  }
  static int calculate`,
  )
  .replace(
    /\n}\n$/,
    `
  static java.util.ArrayList<String> demoList() {
    var list = new java.util.ArrayList<String>(100);
    list.add("first");
    list.add("second");
    return list;
  }
  static class SampleBase {
    int count = 3;
  }
  static class Samples extends SampleBase {
    int count = 7;
    int[] elements = java.util.stream.IntStream.range(100, 128).toArray();
    Samples self = this;
    @Override public String toString() { throw new AssertionError("toString called"); }
  }
  static void writeDeep() throws java.io.IOException {
    Object nested = new Object();
    for (int level = 0; level < 160; level++) nested = new Object[] { nested };
    var output = new java.io.ObjectOutputStream(new java.io.ByteArrayOutputStream());
    output.writeObject(nested);
  }
}
`,
  );

function toolbarControlFocusedInView(control: Locator) {
  return control.evaluate((element) => {
    const bar = element.closest(".gc-file-action-groups");
    if (!bar) return false;
    const bounds = element.getBoundingClientRect();
    const viewport = bar.getBoundingClientRect();
    return (
      document.activeElement === element &&
      bounds.left >= viewport.left - 1 &&
      bounds.right <= viewport.left + bar.clientWidth + 1 &&
      bounds.top >= viewport.top - 1 &&
      bounds.bottom <= viewport.top + bar.clientHeight + 1
    );
  });
}

async function tabToEditorAction(
  page: Page,
  action: Locator,
  key: "Tab" | "Shift+Tab",
) {
  const toolbar = page.locator(".gc-bar");
  const controls = await toolbar
    .locator("button:enabled, select:enabled, input:enabled, a[href]")
    .count();
  for (let index = 0; index < controls; index++) {
    await page.keyboard.press(key);
    assert.equal(await toolbar.locator(":focus").count(), 1);
    if (await toolbarControlFocusedInView(action)) return;
  }
  assert.fail(`${key} でツールバーの対象操作に移動できませんでした`);
}

test(
  "保存済み Java の行停止点と例外停止で変数を調べて終了まで進める",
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
      await writeFile(join(repo, javaRunPath), debugAndExceptionSource);
      const nested = "sample-project/".repeat(7);
      await mkdir(join(repo, nested, "src/example"), { recursive: true });
      await writeFile(join(repo, nested, javaRunPath), debugAndExceptionSource);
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
        let failFirstNextRange = ja;
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) => {
            if (
              failFirstNextRange &&
              operation === "inspectJavaRunValue" &&
              args[4] === 24
            ) {
              failFirstNextRange = false;
              return { kind: "unavailable" };
            }
            return dispatchDesktopRequest(handlers, operation, args);
          },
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
        await page.setViewportSize({ width: 940, height: 640 });
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${ja ? "ja-compact" : "both"}.png`,
          });
        const height = await page
          .locator(".gc-file-host")
          .evaluate((el) => el.getBoundingClientRect().height);
        assert(
          height >= 140,
          `停止中のソースを表示する高さが ${height}px です`,
        );
        const encoding = page.getByRole("combobox", {
          name: text("文字コード", "Encoding"),
        });
        const languageServer = page.getByRole("button", {
          name: text("言語サーバー", "Language server"),
          exact: true,
        });
        if (!ja) {
          const actions = page.getByRole("button", {
            name: "Actions for this file",
            exact: true,
          });
          await actions.click();
          const list = page.locator(".gc-file-action-groups");
          const beforeWheel = await list.evaluate((bar) => bar.scrollTop);
          await list.hover();
          await page.mouse.wheel(0, 80);
          await page.waitForFunction(
            (initial) =>
              (document.querySelector(".gc-file-action-groups")?.scrollTop ??
                initial) > initial,
            beforeWheel,
          );
          if (screenshot)
            await page.screenshot({ path: `${screenshot}-toolbar-wheel.png` });
          await actions.click();
        }
        await encoding.focus();
        await tabToEditorAction(page, languageServer, "Tab");
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-toolbar-focus.png`,
          });
        await tabToEditorAction(page, encoding, "Shift+Tab");

        await run.focus();
        await page.keyboard.press("Enter");
        await dialog
          .getByRole("button", {
            name: text("実行内容を確認", "Review launch"),
          })
          .click({ trial: true });
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-toolbar-dialog.png`,
          });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert(await toolbarControlFocusedInView(run));
        if (ja) await page.setViewportSize({ width: 1440, height: 790 });
        else {
          for (const [name, label] of [
            ["JPA declarations", "JPA"],
            ["Spring MVC endpoints", "Spring MVC"],
          ]) {
            const action = page.getByRole("button", { name, exact: true });
            assert.equal((await action.innerText()).trim(), label);
            assert.equal(await action.getAttribute("title"), name);
          }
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
        const expandSamples = variables.getByRole("button", {
          name: text("samples を展開", "Expand samples"),
        });
        const expandList = variables.getByRole("button", {
          name: text("list を展開", "Expand list"),
        });
        await expandList.focus();
        await page.keyboard.press("Enter");
        const list = variables.locator("li").filter({
          has: page.getByRole("button", {
            name: text("list を折りたたむ", "Collapse list"),
          }),
        });
        await list.waitFor();
        const snapshot = list.getByText(
          text(
            "要素（停止時の内部状態）",
            "Elements (internal state at pause)",
          ),
          { exact: true },
        );
        await snapshot.waitFor();
        await list.getByText("[0]", { exact: true }).waitFor();
        await list.getByText('"first"', { exact: true }).waitFor();
        await list.getByText("[1]", { exact: true }).waitFor();
        await list.getByText('"second"', { exact: true }).waitFor();
        assert.equal(await list.getByText("[2]", { exact: true }).count(), 0);
        if (screenshot) {
          await list
            .getByText('"second"', { exact: true })
            .scrollIntoViewIfNeeded();
          await page.screenshot({
            path: `${screenshot}-${locale}-list-elements.png`,
          });
        }
        const showFields = list.getByRole("button", {
          name: text("フィールドを表示", "Show fields"),
        });
        await showFields.press("Enter");
        await list.getByText("size", { exact: true }).waitFor();
        await list.getByText("elementData", { exact: true }).waitFor();
        await list
          .getByText("java.lang.Object[] (100)", { exact: true })
          .waitFor();
        const showElements = list.getByRole("button", {
          name: text("要素を表示", "Show elements"),
        });
        assert(
          await showElements.evaluate(
            (button) => button === document.activeElement,
          ),
        );
        if (screenshot) {
          await list
            .getByText("modCount", { exact: true })
            .scrollIntoViewIfNeeded();
          await page.screenshot({
            path: `${screenshot}-${locale}-list-fields.png`,
          });
        }
        await showElements.press("Enter");
        await snapshot.waitFor();
        await list.getByText('"second"', { exact: true }).waitFor();
        await list
          .getByRole("button", {
            name: text("list を折りたたむ", "Collapse list"),
          })
          .press("Enter");
        await expandSamples.focus();
        await page.keyboard.press("Enter");
        await variables
          .getByText(text("循環参照", "Circular reference"), { exact: true })
          .waitFor();
        await variables
          .getByText("example.Example$SampleBase", { exact: true })
          .waitFor();
        await variables.getByText("3", { exact: true }).waitFor();
        assert.equal(
          await variables
            .getByRole("button", {
              name: text("samples を折りたたむ", "Collapse samples"),
            })
            .getAttribute("aria-expanded"),
          "true",
        );
        const elements = variables.getByRole("button", {
          name: text(
            "elements (example.Example$Samples) を展開",
            "Expand elements (example.Example$Samples)",
          ),
        });
        await elements.click();
        await variables.getByText("123", { exact: true }).waitFor();
        const nextRange = variables.getByRole("button", {
          name: text("次の範囲", "Next range"),
        });
        await nextRange.focus();
        await page.keyboard.press("Enter");
        if (ja) {
          await variables
            .getByRole("alert")
            .filter({ hasText: "値を取得できませんでした。" })
            .waitFor();
          const retry = variables.getByRole("button", {
            name: "もう一度読み取る",
          });
          await retry.focus();
          await page.keyboard.press("Enter");
          await retry.waitFor({ state: "hidden" });
          const collapsedElements = variables.getByRole("button", {
            name: "elements (example.Example$Samples) を折りたたむ",
          });
          assert(
            await collapsedElements.evaluate(
              (element) => document.activeElement === element,
            ),
          );
        }
        await variables.getByText("[27]", { exact: true }).waitFor();
        await variables.getByText("127", { exact: true }).waitFor();
        assert.equal(await nextRange.getAttribute("aria-disabled"), "true");
        if (!ja)
          assert(
            await nextRange.evaluate(
              (element) => document.activeElement === element,
            ),
          );
        if (screenshot) {
          await variables
            .getByText("[27]", { exact: true })
            .scrollIntoViewIfNeeded();
          await page.screenshot({
            path: `${screenshot}-${locale}-variables.png`,
          });
        }
        await variables
          .getByRole("button", {
            name: text("samples を折りたたむ", "Collapse samples"),
          })
          .click();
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
          .getByRole("button", { name: /Example\.calculate.*Example\.java:14/ })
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
          .getByRole("button", { name: /Example\.calculate.*Example\.java:15/ })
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
        await panel
          .getByRole("button", { name: text("閉じる", "Close") })
          .click();
        await run.click();
        await dialog.getByLabel(text("モード", "Mode")).selectOption("debug");
        await dialog
          .getByLabel(text("引数（JSON 配列）", "Arguments (JSON array)"))
          .fill(ja ? '["--fail"]' : '["--deep"]');
        await dialog
          .getByLabel(text("停止点の行番号", "Breakpoint lines"))
          .fill("");
        await dialog
          .getByLabel(text("例外で停止", "Stop on exceptions"))
          .selectOption(ja ? "uncaught" : "caught");
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-exception-settings.png`,
          });
        await dialog
          .getByRole("button", {
            name: text("実行内容を確認", "Review launch"),
          })
          .click();
        await dialog
          .getByText(text("未捕捉のみ", "Caught only"), { exact: true })
          .waitFor();
        await dialog.getByText(text("なし", "None"), { exact: true }).waitFor();
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-exception-confirm.png`,
          });
        await dialog
          .getByRole("button", { name: text("実行を開始", "Start Java") })
          .click();
        const exception = panel.getByRole("region", {
          name: text("例外停止", "Exception stop"),
        });
        const reason = exception.getByText(
          text("未捕捉の例外", "Caught exception"),
          { exact: true },
        );
        const expectedType = exception.getByText(
          text(
            "java.lang.IllegalStateException",
            "java.io.NotSerializableException",
          ),
          { exact: true },
        );
        await reason.waitFor();
        if (!ja) {
          for (
            let observed = 0;
            observed < 100 && !(await expectedType.isVisible());
            observed++
          ) {
            const previous = await reason.elementHandle();
            await resume.click();
            await previous.waitForElementState("hidden");
            await reason.waitFor();
          }
          await expectedType.waitFor();
          const sourceFrame = stack.getByRole("button", {
            name: /^#\d+ example\.Example\.writeDeep/,
          });
          assert.equal(await sourceFrame.getAttribute("aria-pressed"), "true");
          const frameNumber = Number(
            /^#(\d+)/.exec(await sourceFrame.innerText())?.[1],
          );
          assert(frameNumber > 12);
          await stack
            .getByText(`${frameNumber - 12} frames omitted`, { exact: true })
            .waitFor();
          assert(
            await sourceFrame.evaluate((button) => {
              const stack = button.closest("ol")!.getBoundingClientRect();
              const row = button.getBoundingClientRect();
              return row.top >= stack.top && row.bottom <= stack.bottom + 1;
            }),
          );
        }
        await expectedType.waitFor();
        await exception.getByText("main", { exact: true }).waitFor();
        await exception.getByText(/^#\d+$/).waitFor();
        await variables
          .getByText(text("result", "nested"), { exact: true })
          .waitFor();
        await variables
          .getByText(text("15", "java.lang.Object[] (1)"), { exact: true })
          .waitFor();
        const sourceText = text("IllegalStateException", "writeObject(nested)");
        const sourceLine =
          debugAndExceptionSource
            .split("\n")
            .findIndex((line) => line.includes(sourceText)) + 1;
        const goToThrow = panel.getByRole("button", {
          name: text(`${sourceLine} 行へ移動`, `Go to line ${sourceLine}`),
        });
        await goToThrow.click();
        await page.waitForFunction((sourceText) => {
          const editor = document.querySelector(".gc-file-host");
          const cursor = editor?.querySelector(".cursors-layer .cursor");
          const line = [...(editor?.querySelectorAll(".view-line") ?? [])].find(
            (candidate) => candidate.textContent?.includes(sourceText),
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
        }, sourceText);
        if (screenshot)
          await page.screenshot({
            path: `${screenshot}-${locale}-exception-paused.png`,
          });
        await writeFile(
          join(session.cwd, ja ? javaRunPath : nested + javaRunPath),
          `// different saved version\n${debugAndExceptionSource}`,
        );
        await goToThrow.click();
        await panel
          .getByRole("alert")
          .filter({
            hasText: text(
              "停止時の保存版を開けませんでした。編集中のファイルと実行対象の版を確認してください。",
              "Could not open the source for this pause. Check the current draft and the saved source version.",
            ),
          })
          .waitFor();
        if (ja) {
          await resume.click();
          await panel.getByText("終了コード 1", { exact: true }).waitFor();
          await panel.getByText(/IllegalStateException: total: 15/).waitFor();
        } else {
          await panel
            .getByRole("button", { name: "Stop", exact: true })
            .click();
          await panel.getByText("Stopped", { exact: true }).waitFor();
        }
        await page.close();
      }
      assert.deepEqual(errors, []);
      process.stdout.write(
        "保存済み Java の行停止点・ステップ・例外停止、変数、版を照合した行移動、終了の操作を日英で確認しました。\n",
      );
    } finally {
      await browser.close();
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
