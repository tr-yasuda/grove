import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileTextVersion } from "../src/modules/editor/location.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "debug.mjs";
const source = 'console.log("target process");\n';

async function waitForPhase(service: Service, id: string, phase: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const run = service.api.nodeRunState(id);
    if (run?.phase === phase) return run;
    await delay(25);
  }
  throw Error(`Node.js の状態が ${phase} になりませんでした。`);
}

async function startDebug(service: Service, id: string) {
  const preview = await service.api.prepareNodeRun(id, path, {
    version: fileTextVersion(source),
    mode: "debug",
    args: ["sample argument"],
    breakpoints: [],
  });
  if (preview.kind !== "ready") throw Error(preview.kind);
  const started = service.api.startNodeRun(id, preview.token);
  if (started.kind !== "started") throw Error(started.kind);
  const run = await waitForPhase(service, id, "paused");
  assert.equal(run.id, started.id);
  return run;
}

test("別の作業先で停止中の同名ファイルを一覧で識別し、対応する実行パネルを開く", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-running-programs-"));
  process.env.ADE_WORKTREES = join(scratch, "worktrees");
  const service = new Service(join(scratch, "grove.sqlite"), () => {});
  const browser = await launchChromium();
  try {
    const repo = join(scratch, "repository");
    await mkdir(repo);
    await writeFile(join(repo, path), source);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "base");

    const editing = await service.api.create(repo, "編集中の作業");
    const first = await service.api.create(repo, "請求処理の修正");
    const second = await service.api.create(repo, "在庫チェックの修正");
    const firstRun = await startDebug(service, first.id);
    let secondRun = await startDebug(service, second.id);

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
      const text = (ja: string, en: string) => (locale === "ja" ? ja : en);
      const page = await browser.newPage({
        viewport: { width: locale === "ja" ? 1320 : 480, height: 760 },
      });
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => errors.push(error.message));
      let endAfterVerification: "stop" | "restart" | undefined;
      let delayFirstPanel = false;
      const firstPanelRequested = deferred<void>();
      const releaseFirstPanel = deferred<void>();
      await page.exposeFunction(
        "invoke",
        async (operation: string, ...args: unknown[]) => {
          if (
            operation === "nodeRunState" &&
            args[0] === first.id &&
            delayFirstPanel
          ) {
            firstPanelRequested.resolve();
            await releaseFirstPanel.promise;
          }
          const result = dispatchDesktopRequest(handlers, operation, args);
          if (operation === "isRunningProgram" && endAfterVerification) {
            const action = endAfterVerification;
            endAfterVerification = undefined;
            assert.equal(result, true);
            service.api.stopNodeRun(second.id, secondRun.id);
            await waitForPhase(service, second.id, "finished");
            if (action === "restart")
              secondRun = await startDebug(service, second.id);
          }
          return result;
        },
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
        { id: editing.id, path, locale },
      );
      await page.goto(new URL("../dist/index.html", import.meta.url).href);
      const editor = page.locator('.gc-file-host[aria-busy="false"]');
      await editor.waitFor();

      const title = text("実行とデバッグ", "Run and debug");
      const list = page.getByRole("dialog", { name: title, exact: true });
      const toolbar = page.getByRole("button", { name: title, exact: true });
      const firstRow = list.getByRole("button", {
        name: new RegExp(first.name),
      });
      const secondRow = list.getByRole("button", {
        name: new RegExp(second.name),
      });
      const runLauncher = page.getByRole("button", {
        name: text("Node.js を実行またはデバッグ", "Run or debug Node.js"),
        exact: true,
      });
      if (locale === "ja") {
        await editor.locator(".view-line").first().click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(" // 未保存の下書き");
        await runLauncher.and(page.locator(":disabled")).waitFor();

        await page.keyboard.press("Control+Shift+P");
        const command = page.getByRole("combobox", {
          name: "コマンドパレット",
        });
        await command.fill(title);
        await page.getByRole("option", { name: /実行とデバッグ/ }).waitFor();
        await command.press("Enter");
      } else await toolbar.click();

      await firstRow.getByText(first.cwd, { exact: true }).waitFor();
      await secondRow.getByText(second.cwd, { exact: true }).waitFor();
      assert.equal(await list.getByText(path, { exact: true }).count(), 2);
      assert.equal(
        await list
          .getByText(text("一時停止中", "Paused"), { exact: true })
          .count(),
        2,
      );
      assert(
        await list
          .locator("section")
          .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      );
      const screenshot = process.env.GROVE_RUNNING_PROGRAMS_SCREENSHOTS;
      if (screenshot)
        await page.screenshot({ path: `${screenshot}-${locale}.png` });

      const currentSession = () =>
        page.evaluate(() =>
          JSON.parse(localStorage.getItem("current") ?? '""'),
        );
      if (locale === "ja") {
        await firstRow.press("Enter");
        await list
          .getByRole("alert")
          .getByText(/未保存の変更を保存/)
          .waitFor();
        await firstRow.and(page.locator(":focus")).waitFor();
        assert.equal(await currentSession(), editing.id);
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "hidden" });
        await editor.getByText(/未保存の下書き/).waitFor();
        const save = page.getByRole("button", { name: "保存", exact: true });
        await save.click();
        await page.getByText("保存済み", { exact: true }).waitFor();
        assert.match(
          await readFile(join(editing.cwd, path), "utf8"),
          /未保存の下書き/,
        );
        await toolbar.click();
        await secondRow.waitFor();

        service.api.stopNodeRun(second.id, secondRun.id);
        await waitForPhase(service, second.id, "finished");
        secondRun = await startDebug(service, second.id);
        await secondRow.press("Enter");
        await list
          .getByRole("alert")
          .getByText(/別の実行に切り替わりました/)
          .waitFor();
        assert.equal(await currentSession(), editing.id);
        await list.getByRole("button", { name: "再読み込み" }).click();
        await secondRow
          .and(page.locator('button:not([aria-disabled="true"])'))
          .waitFor();
      }

      const panel = page.getByRole("region", {
        name: text("Node.js の実行", "Node.js run"),
        exact: true,
      });
      if (locale === "en") {
        for (const action of ["stop", "restart"] as const) {
          endAfterVerification = action;
          await secondRow.press("Enter");
          await list.waitFor({ state: "hidden" });
          await page
            .getByText(
              "The selected run ended or was replaced. Reload the list.",
            )
            .waitFor();
          await panel
            .getByText(action === "stop" ? "Stopped" : "Paused", {
              exact: true,
            })
            .waitFor();
          assert.equal(await panel.and(page.locator(":focus")).count(), 0);
          if (action === "stop")
            secondRun = await startDebug(service, second.id);
          await toolbar.click();
          await secondRow.waitFor();
        }
      }
      await secondRow.press("Enter");
      await list.waitFor({ state: "hidden" });
      await panel.and(page.locator(":focus")).waitFor();
      assert.equal(await currentSession(), second.id);
      assert.equal(service.api.nodeRunState(first.id)?.id, firstRun.id);
      assert.equal(service.api.nodeRunState(first.id)?.phase, "paused");
      if (locale === "ja") {
        await panel.getByRole("button", { name: "再開", exact: true }).click();
        await waitForPhase(service, second.id, "finished");
        await panel.getByText("target process", { exact: true }).waitFor();
        assert.equal(service.api.nodeRunState(first.id)?.phase, "paused");
        secondRun = await startDebug(service, second.id);
      } else {
        await toolbar.click();
        await firstRow.waitFor();
        delayFirstPanel = true;
        await firstRow.press("Enter");
        try {
          await list.waitFor({ state: "hidden" });
          await Promise.race([
            firstPanelRequested.promise,
            delay(5_000, undefined, { ref: false }).then(() =>
              assert.fail("移動先の実行パネルが状態を照会しませんでした。"),
            ),
          ]);
          const prompt = page.getByTestId("prompt");
          await prompt.click();
          delayFirstPanel = false;
          releaseFirstPanel.resolve();
          await panel.getByText("Paused", { exact: true }).waitFor();
          assert.equal(await currentSession(), first.id);
          assert.equal(await prompt.and(page.locator(":focus")).count(), 1);
        } finally {
          releaseFirstPanel.resolve();
        }
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
