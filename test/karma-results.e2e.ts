import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const karmaProject = process.env.GROVE_TEST_KARMA_PROJECT;
const chrome = process.env.GROVE_TEST_KARMA_CHROME ?? process.env.CHROMIUM;
const application = new URL("../dist/index.html", import.meta.url).href;
const modulePath = "packages/web";
const failureName = "Invoice rejects an incorrect total";
const oldReport =
  '<testsuite tests="1" failures="1" errors="0"><testcase name="Stale failure"><failure>stale</failure></testcase></testsuite>';
const PLAYWRIGHT_WAIT_MS = 15_000;
const PROCESS_EXIT_WAIT_MS = 2_000;
const firstSpec = `describe("Invoice", () => {
  it("renders the total", () => expect(20 + 22).toBe(42));
});`;
const secondSpec = `describe("Invoice", () => {
  it("rejects an incorrect total", () => expect(20 + 22).toBe(41));
});`;
const heldSpec = `describe("Invoice", () => {
  it("can be stopped", (_done) => {
    console.log("KARMA_BROWSER_TEST_STARTED");
  }, ${PLAYWRIGHT_WAIT_MS});
});`;

async function setupProject(repo: string) {
  const module = join(repo, modulePath);
  await mkdir(module, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  await writeFile(
    join(module, "package.json"),
    JSON.stringify({ scripts: { "test:browser": "node browser-tests.cjs" } }),
  );
  await writeFile(
    join(module, "browser-tests.cjs"),
    `
const { createRequire } = require("node:module");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const project = process.env.GROVE_TEST_KARMA_PROJECT;
const requireKarma = createRequire(join(project, "package.json"));
const { Server, config } = requireKarma("karma");
const outputDir = process.env.GROVE_KARMA_JUNIT_DIR;
const diagnostics = process.env.GROVE_TEST_KARMA_STATE;
writeFileSync(join(diagnostics, "server.pid"), String(process.pid));
if (outputDir) writeFileSync(join(diagnostics, "report-path"), outputDir);

const settings = {
  basePath: process.cwd(),
  hostname: "127.0.0.1",
  listenAddress: "127.0.0.1",
  port: 0,
  singleRun: true,
  colors: false,
  autoWatch: false,
  frameworks: ["jasmine"],
  files: ["invoice.spec.js"],
  browsers: ["GroveChromeHeadless"],
  customLaunchers: {
    GroveChromeHeadless: {
      base: "ChromeHeadless",
      flags: ["--remote-debugging-port=0"],
    },
  },
  plugins: [
    requireKarma("karma-jasmine"),
    requireKarma("karma-chrome-launcher"),
    requireKarma("karma-junit-reporter"),
  ],
  reporters: ["progress", "junit"],
  junitReporter: { outputFile: join(process.cwd(), "TESTS-Previous.xml") },
  browserConsoleLogOptions: { terminal: true, level: "log" },
};
config.parseConfig(null, settings, { promiseConfig: true, throwErrors: true })
  .then((parsed) => {
    if (outputDir) parsed.set({
      junitReporter: { outputDir, outputFile: null, useBrowserName: true, xmlVersion: 0 },
    });
    return new Server(parsed, process.exit).start();
  })
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
`,
  );
  await writeFile(join(module, "invoice.spec.js"), firstSpec);
  await writeFile(join(module, "TESTS-Previous.xml"), oldReport);
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
}

async function processStart(pid: number) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (fields[0] !== "Z" && fields[0] !== "X") return fields[19];
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ESRCH") throw error;
  }
}

async function assertProcessesExited(
  processes: { name: string; pid: number; started: string }[],
) {
  const deadline = performance.now() + PROCESS_EXIT_WAIT_MS;
  for (const { name, pid, started } of processes) {
    let observed = await processStart(pid);
    while (observed === started && performance.now() < deadline) {
      await setTimeout(25);
      observed = await processStart(pid);
    }
    assert.notEqual(observed, started, `${name} のプロセスが残りました`);
  }
}

test(
  "Chromium で Karma の成功と失敗を確認し、中断後にブラウザーとサーバーが終了する",
  {
    skip:
      !(process.platform === "linux" && karmaProject && chrome) &&
      "Linux で GROVE_TEST_KARMA_PROJECT と GROVE_TEST_KARMA_CHROME を指定してください。",
  },
  async () => {
    assert(karmaProject && chrome);
    const scratch = await mkdtemp(join(tmpdir(), "grove-karma-e2e-"));
    const repo = join(scratch, "repo");
    const chromeLauncher = join(scratch, "launch-chrome");
    const profile = join(scratch, "profile.sqlite");
    const browser = await launchChromium();
    let page: Page | undefined;
    const service = new Service(profile, (id) => {
      void page
        ?.evaluate(
          (session) =>
            window.dispatchEvent(
              new CustomEvent("grove-activity", { detail: session }),
            ),
          id,
        )
        .catch(() => {});
    });
    process.env.ADE_WORKTREES = join(scratch, "worktrees");
    process.env.GROVE_TEST_KARMA_STATE = scratch;
    process.env.GROVE_TEST_KARMA_CHROMIUM = chrome;
    process.env.CHROME_BIN = chromeLauncher;
    try {
      await writeFile(
        chromeLauncher,
        '#!/bin/sh\nprintf "%s\\n" "$$" > "$GROVE_TEST_KARMA_STATE/chrome.pid"\nexec "$GROVE_TEST_KARMA_CHROMIUM" "$@"\n',
        { mode: 0o700 },
      );
      await setupProject(repo);
      const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
        ...service.api,
        choose: async () => undefined,
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        setDialogLanguage: () => {},
        pluginCatalog: async () => "[]",
      };
      for (const locale of ["ja", "en"] as const) {
        const session = await service.create(repo, "Karma");
        const cwd = join(session.cwd, modulePath);
        const spec = join(cwd, "invoice.spec.js");
        const tr = <T>(ja: T, en: T) => (locale === "ja" ? ja : en);
        page = await browser.newPage({
          viewport:
            locale === "ja"
              ? { width: 1400, height: 900 }
              : { width: 850, height: 740 },
        });
        page.setDefaultTimeout(PLAYWRIGHT_WAIT_MS);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const detailReceived = deferred<void>();
        const releaseDetail = deferred<void>();
        let holdDetail = false;
        await page.exposeFunction(
          "invoke",
          async (key: string, ...args: unknown[]) => {
            const result = await dispatchDesktopRequest(handlers, key, args);
            if (key === "karmaResult" && holdDetail) {
              assert.ok(Array.isArray(result) && result.length);
              detailReceived.resolve();
              await releaseDetail.promise;
            }
            return result;
          },
        );
        await page.addInitScript(
          ({ locale, current }) => {
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(current));
            window.grove = {
              invoke: Reflect.get(window, "invoke"),
              on(listener) {
                function update(event: Event) {
                  if (
                    event instanceof CustomEvent &&
                    typeof event.detail === "string"
                  )
                    listener(event.detail);
                }
                window.addEventListener("grove-activity", update);
                return () =>
                  window.removeEventListener("grove-activity", update);
              },
            };
          },
          { locale, current: session.id },
        );
        await page.goto(application);
        const log = page.getByRole("log", { name: tr("履歴", "Activity") });
        const command = "npm run test:browser";
        const task = (state: string) =>
          log
            .locator("article.jobResult")
            .filter({ hasText: `${state} · ${modulePath} · ${command}` });
        const openResult = tr(
          "Karma のテスト結果を開く",
          "Open Karma test results",
        );
        const screenshotDir = process.env.GROVE_KARMA_SCREENSHOTS;
        const screenshot = async (name: string) => {
          if (!screenshotDir || !page) return;
          await mkdir(screenshotDir, { recursive: true });
          await page.screenshot({
            path: join(screenshotDir, `karma-${locale}-${name}.png`),
          });
        };
        async function startWithCapture() {
          assert(page);
          await page.getByTestId("run-tasks").press("Enter");
          const dialog = page.getByRole("dialog", {
            name: tr("ビルド・テスト", "Build & test"),
          });
          await dialog
            .getByRole("combobox", { name: tr("作業先", "Working directory") })
            .selectOption(modulePath);
          await dialog.getByRole("button", { name: `npm ${command}` }).click();
          const collect = dialog.getByRole("checkbox", {
            name: tr(
              "Karma の JUnit 結果を取り込む",
              "Collect Karma JUnit results",
            ),
          });
          assert.equal(await collect.isChecked(), false);
          await collect.check();
          const box = await collect.boundingBox();
          assert.ok(
            box && box.width <= 20,
            "チェックボックスの幅がラベルを押しのけています",
          );
          const run = dialog.getByRole("button", {
            name: tr("実行する", "Run"),
            exact: true,
          });
          if (
            !service.api
              .detail(session.id)
              .events.some((event) => event.jobResult)
          ) {
            await run.scrollIntoViewIfNeeded();
            await screenshot("confirmation");
          }
          await run.click();
          await dialog.waitFor({ state: "hidden" });
        }

        await startWithCapture();
        await log.locator("article.jobResult").first().waitFor();
        assert.ok(
          (await readFile(join(cwd, "TESTS-Previous.xml"), "utf8")) ===
            oldReport,
          "固定出力先の以前の JUnit XML が更新されました。",
        );
        const completed = task(tr("完了", "Completed"));
        await completed
          .getByText(tr(/成功 1 · 失敗 0/, /Passed 1 · Failed 0/))
          .waitFor();
        await completed.getByRole("button", { name: openResult }).click();
        await completed
          .getByText("Invoice renders the total", { exact: true })
          .waitFor();
        assert.equal(await completed.getByText("Stale failure").count(), 0);
        await assert.rejects(
          access(await readFile(join(scratch, "report-path"), "utf8")),
          { code: "ENOENT" },
        );
        await completed
          .getByRole("button", {
            name: tr("Karma のテスト結果を閉じる", "Close Karma test results"),
          })
          .click();

        await writeFile(spec, secondSpec);
        await completed
          .getByRole("button", {
            name: tr("再実行を確認", "Review rerun"),
          })
          .click();
        const rerun = page.getByRole("dialog", {
          name: tr("現在の作業ツリーで再実行", "Rerun in the current worktree"),
        });
        await rerun
          .getByText(
            tr(/この再実行でも Karma/, /This rerun also collects Karma/),
          )
          .waitFor();
        await rerun
          .getByRole("button", { name: tr("再実行する", "Rerun task") })
          .click();
        const failed = task(tr("失敗", "Failed"));
        await failed
          .getByText(tr(/成功 0 · 失敗 1/, /Passed 0 · Failed 1/))
          .waitFor();
        await failed.getByRole("button", { name: openResult }).click();
        await failed
          .getByRole("button", {
            name: tr("失敗とエラーのみ", "Failures and errors only"),
          })
          .click();
        await failed
          .locator("summary")
          .filter({ hasText: failureName })
          .press("Enter");
        await failed.getByText(/Expected 42 to be 41/).waitFor();
        await log
          .getByText(tr("タスクが失敗しました（1）", "The task failed (1)."), {
            exact: true,
          })
          .waitFor();
        await screenshot("failure");

        await writeFile(spec, heldSpec);
        const terminal = page.getByTitle(
          tr("ターミナルの表示切り替え", "Toggle terminal"),
        );
        await terminal.click();
        await startWithCapture();
        await log
          .getByText(/KARMA_BROWSER_TEST_STARTED/)
          .first()
          .waitFor();
        const terminalClass = await terminal.getAttribute("class");
        assert.match(terminalClass ?? "", /selected/);
        await terminal.click();
        await page
          .getByRole("region", {
            name: tr("ターミナル", "Terminal"),
            exact: true,
          })
          .waitFor({ state: "hidden" });
        const stop = page.getByRole("button", {
          name: tr("中断", "Stop"),
          exact: true,
        });
        const processes = await Promise.all(
          [
            ["ChromeHeadless", "chrome.pid"],
            ["Karma", "server.pid"],
          ].map(async ([name, file]) => {
            const pid = Number(await readFile(join(scratch, file), "utf8"));
            assert.ok(Number.isInteger(pid) && pid > 1);
            const started = await processStart(pid);
            assert.ok(started, `${name} が中断前に終了しました`);
            return { name, pid, started };
          }),
        );
        await stop.press("Enter");
        const interrupted = task(tr("中断", "Interrupted"));
        await interrupted
          .getByText(tr(/実行を中断したため/, /The run was stopped/))
          .waitFor();
        assert.equal(
          await interrupted.getByRole("button", { name: openResult }).count(),
          0,
        );
        await assertProcessesExited(processes);
        await assert.rejects(
          access(await readFile(join(scratch, "report-path"), "utf8")),
          { code: "ENOENT" },
        );
        await screenshot("interrupted");

        try {
          if (locale === "en") {
            await failed
              .getByRole("button", { name: "Close Karma test results" })
              .click();
            holdDetail = true;
            await failed.getByRole("button", { name: openResult }).click();
            await Promise.race([
              detailReceived.promise,
              setTimeout(PLAYWRIGHT_WAIT_MS, undefined, { ref: false }).then(
                () => {
                  assert.fail("アーカイブ前の詳細の応答を保留できませんでした");
                },
              ),
            ]);
            await failed.getByText("Loading details…").waitFor();
          } else {
            await failed
              .getByText(/Expected 42 to be 41/)
              .waitFor({ state: "attached" });
          }
          await page
            .getByRole("button", {
              name: tr("アーカイブ", "Archive"),
              exact: true,
            })
            .click();
          const restore = page.getByRole("button", {
            name: tr("復元", "Restore"),
            exact: true,
          });
          await restore.waitFor();
          const expired = failed.getByText(
            tr(
              /詳細の保持期間を過ぎています/,
              /The retained details are no longer available/,
            ),
          );
          await expired.waitFor();
          assert.equal(
            await failed.getByText(/Expected 42 to be 41/).count(),
            0,
          );
          assert.equal(service.api.detail(session.id).karmaRunIds, undefined);
          releaseDetail.resolve();
          await restore.click();
          await page
            .getByRole("button", {
              name: tr("アーカイブ", "Archive"),
              exact: true,
            })
            .waitFor();
          await expired.waitFor();
          assert.equal(
            await failed.getByText(/Expected 42 to be 41/).count(),
            0,
          );
          assert.equal(
            await failed.getByRole("button", { name: openResult }).count(),
            0,
          );
        } finally {
          releaseDetail.resolve();
        }
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await browser.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
