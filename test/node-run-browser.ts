import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "src/debug sample.mjs";
const source =
  [
    "function calculate(input) {",
    "  const tripled = input * 3;",
    "  const total = tripled + 1;",
    "  return total;",
    "}",
    "console.log(calculate(7), JSON.stringify(process.argv.slice(2)));",
  ].join("\n") + "\n";
const modified = "// changed from outside Grove\n" + source;

const scratch = await mkdtemp(join(tmpdir(), "grove-node-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "grove.sqlite"), () => {});
const browser = await launchChromium();
try {
  const repo = join(scratch, "repo");
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, path), source);
  await writeFile(join(repo, "notes.txt"), "別のファイル\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const session = await service.api.create(repo, "Node.js");
  const entrypoint = new URL("../dist/index.html", import.meta.url).href;
  const screenshot = process.env.GROVE_NODE_RUN_SCREENSHOTS;
  const errors: string[] = [];

  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const text = (japanese: string, english: string) =>
      ja ? japanese : english;
    const page = await browser.newPage({
      viewport: { width: ja ? 1400 : 940, height: 760 },
    });
    page.setDefaultTimeout(10_000);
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
    let stateFault = false;
    let stateReadFailed = false;
    const stateReadResumed = deferred<void>();
    let delayLocation = false;
    const locationRequested = deferred<void>();
    const locationReply = deferred<void>();
    const locationReturned = deferred<void>();
    await page.exposeFunction(
      "invoke",
      async (operation: string, ...args: unknown[]) => {
        if (operation === "nodeRunState" && stateFault) {
          if (!stateReadFailed) {
            stateReadFailed = true;
            throw Error("状態取得の応答を失った");
          }
          await stateReadResumed.promise;
        }
        if (operation === "readWorktreeLocation" && delayLocation) {
          locationRequested.resolve();
          await locationReply.promise;
          const result: unknown = await dispatchDesktopRequest(
            handlers,
            operation,
            args,
          );
          locationReturned.resolve();
          return result;
        }
        return dispatchDesktopRequest(handlers, operation, args);
      },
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
    await page.goto(entrypoint);
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();

    const launchLabel = text(
      "Node.js を実行またはデバッグ",
      "Run or debug Node.js",
    );
    const open = page.getByRole("button", { name: launchLabel, exact: true });
    await open.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: launchLabel });
    await dialog.getByLabel(text("モード", "Mode")).selectOption("debug");
    await dialog
      .getByLabel(text("引数（JSON 配列）", "Arguments (JSON array)"))
      .fill('["two words",""]');
    await dialog
      .getByLabel(text("停止点の行番号", "Breakpoint lines"))
      .fill("3, 5");
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${locale}-settings.png` });
    await dialog
      .getByRole("button", { name: text("実行内容を確認", "Review launch") })
      .click();
    await dialog.getByText(session.cwd, { exact: true }).waitFor();
    await dialog.getByText('["two words",""]', { exact: true }).waitFor();
    assert(
      await dialog
        .locator("form")
        .evaluate((form) => form.scrollWidth <= form.clientWidth + 1),
    );
    assert.equal(
      service.api.nodeRunState(session.id)?.phase ?? "idle",
      ja ? "idle" : "finished",
    );
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${locale}-confirm.png` });
    await dialog
      .getByRole("button", { name: text("実行を開始", "Start Node.js") })
      .click();

    const panel = page.getByRole("region", {
      name: text("Node.js の実行", "Node.js run"),
      exact: true,
    });
    await panel
      .getByRole("status")
      .getByText(text("一時停止中", "Paused"))
      .waitFor();
    await panel
      .getByText(text("5 行には停止できません", "Line 5 cannot be bound"), {
        exact: true,
      })
      .waitFor();
    stateFault = true;
    await panel
      .getByRole("alert")
      .getByText(
        text(
          "実行状態を確認できませんでした。再取得しています。",
          "Could not read the run state. Retrying.",
        ),
      )
      .waitFor();
    assert.equal(
      await panel
        .getByRole("button", { name: text("停止", "Stop"), exact: true })
        .isEnabled(),
      true,
    );
    stateFault = false;
    stateReadResumed.resolve();
    await panel.getByRole("alert").waitFor({ state: "hidden" });
    await panel
      .getByRole("button", { name: text("再開", "Resume"), exact: true })
      .click();
    const stack = panel.getByRole("region", {
      name: text("コールスタック", "Call stack"),
    });
    await stack
      .getByRole("button", { name: /calculate.*debug sample\.mjs:3/ })
      .waitFor();
    const variables = panel.getByRole("region", {
      name: text("変数", "Variables"),
    });
    await variables.getByText("tripled", { exact: true }).waitFor();
    await variables.getByText("21", { exact: true }).waitFor();
    assert(
      await stack
        .getByRole("group")
        .evaluate((frames) => frames.scrollWidth <= frames.clientWidth + 1),
    );
    if (ja) {
      delayLocation = true;
      const openFrame = panel.getByRole("button", {
        name: "選択位置を開く",
        exact: true,
      });
      await openFrame.click();
      await locationRequested.promise;
      const otherFrame = stack.getByRole("group").getByRole("button").nth(1);
      await otherFrame.click();
      delayLocation = false;
      locationReply.resolve();
      await locationReturned.promise;
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      assert(
        await otherFrame.evaluate(
          (button) => document.activeElement === button,
        ),
      );
      await stack
        .getByRole("button", { name: /calculate.*debug sample\.mjs:3/ })
        .click();
    }
    await panel
      .getByRole("button", {
        name: text("選択位置を開く", "Open selected location"),
        exact: true,
      })
      .click();
    await page.waitForFunction(() => {
      const editor = document.querySelector(".gc-file-host");
      const cursor = editor?.querySelector(".cursors-layer .cursor");
      const target = [...(editor?.querySelectorAll(".view-line") ?? [])].find(
        (line) =>
          line.textContent?.replaceAll("\u00a0", " ").includes("const total"),
      );
      return !!(
        cursor &&
        target &&
        editor?.contains(document.activeElement) &&
        Math.abs(
          cursor.getBoundingClientRect().top -
            target.getBoundingClientRect().top,
        ) < 3
      );
    });
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${locale}-pause.png` });

    await panel
      .getByRole("button", {
        name: text("ステップオーバー", "Step over"),
        exact: true,
      })
      .click();
    await stack
      .getByRole("button", { name: /calculate.*debug sample\.mjs:4/ })
      .waitFor();
    await writeFile(join(session.cwd, path), modified);
    await panel
      .getByRole("button", {
        name: text("選択位置を開く", "Open selected location"),
        exact: true,
      })
      .click();
    await panel
      .getByRole("alert")
      .getByText(
        text(
          "実行時の位置を開けませんでした。エディターの版を確認してください。",
          "Could not open the running location. Check the saved file version.",
        ),
      )
      .waitFor();
    await panel
      .getByRole("button", { name: text("再開", "Resume"), exact: true })
      .click();
    await panel
      .getByRole("status")
      .getByText(text("終了コード 0", "Exit code 0"))
      .waitFor();
    await panel
      .getByRole("region", { name: text("標準出力", "Standard output") })
      .getByText('22 ["two words",""]', { exact: true })
      .waitFor();
    await writeFile(join(session.cwd, path), source);
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
