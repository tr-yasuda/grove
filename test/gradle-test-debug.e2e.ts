import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  debugLine,
  defaultPackageReport,
  debugReport,
  debugSource,
  gradle,
  gradleDebugAvailable,
  produceGradleReport,
  writeGradleDebugFixture,
} from "./fixtures/gradleDebug.ts";

test(
  "Gradle の失敗メソッドを XML で選び、配列とリストを展開して再開・停止する",
  {
    skip:
      !gradleDebugAvailable &&
      "Linux、JDK 17 以降、GROVE_TEST_GRADLE に Gradle 8.14.4 が必要です。",
  },
  async () => {
    assert(gradle);
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-gradle-debug-browser-"),
    );
    process.env.ADE_WORKTREES = join(scratch, "worktrees");
    process.env.GRADLE_USER_HOME = join(scratch, "gradle");
    process.env.PATH = join(gradle, "..") + ":" + process.env.PATH;
    const repo = join(scratch, "repo");
    const service = new Service(join(scratch, "profile.sqlite"), () => {});
    const browser = await launchChromium();
    try {
      await writeGradleDebugFixture(repo);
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
      for (const locale of ["ja", "en"] as const) {
        const session = await service.create(repo, "Gradle");
        await produceGradleReport(session.cwd);
        const reportPath =
          locale === "ja"
            ? defaultPackageReport
            : debugReport.replace("example.", "Example.");
        const sourcePath =
          locale === "ja"
            ? "app/src/test/java/AmountTest.java"
            : debugSource.replace("/example/", "/Example/");
        const testName =
          locale === "ja"
            ? "AmountTest.rejectsNegativeAmount"
            : "Example.AmountTest.rejectsNegativeAmount";
        const reportOnDisk = await readFile(join(session.cwd, reportPath));
        const page = await browser.newPage({
          viewport: { width: locale === "ja" ? 1440 : 940, height: 820 },
        });
        const t = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const startReceived = deferred<void>();
        const sendReply = deferred<void>();
        try {
          let acceptedStarts = 0;
          await page.exposeFunction(
            "invoke",
            async (key: string, ...args: unknown[]) => {
              const result = dispatchDesktopRequest(handlers, key, args);
              if (key === "startJavaRun" && result === true) {
                acceptedStarts++;
                startReceived.resolve();
                if (locale === "en") {
                  await sendReply.promise;
                  throw Error("試験で開始受付後の応答を消失");
                }
              }
              return result;
            },
          );
          await page.addInitScript(
            ({ locale, id, path }) => {
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("editing", "true");
              localStorage.setItem("selected", JSON.stringify(path));
              Reflect.set(window, "grove", {
                invoke: Reflect.get(window, "invoke"),
                on: () => () => {},
              });
            },
            { locale, id: session.id, path: sourcePath },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          await page.getByTestId("run-tasks").press("Enter");
          const dialog = page.getByRole("dialog", {
            name: t("ビルド・テスト", "Build & test"),
          });
          await dialog
            .getByRole("button", {
              name: t("XML テストレポート", "XML test report"),
            })
            .press("Enter");
          const report = dialog.getByRole("textbox", {
            name: t("XML レポートのパス", "XML report path"),
          });
          await report.fill(reportPath);
          await report.press("Enter");
          const failure = dialog
            .locator("summary")
            .filter({ hasText: "rejectsNegativeAmount" });
          await failure.press("Enter");
          const debug = dialog.getByRole("button", {
            name: t("この Gradle テストをデバッグ", "Debug this Gradle test"),
          });
          await debug.press("Enter");
          assert.equal(service.api.javaRunState(session.id), undefined);
          const confirmation = dialog.getByLabel(
            t("Gradle テストのデバッグ確認", "Confirm Gradle test debug"),
          );
          await confirmation
            .getByText(testName, {
              exact: true,
            })
            .waitFor();
          const prefix = process.env.GROVE_GRADLE_DEBUG_SCREENSHOTS;
          if (prefix)
            await page.screenshot({ path: `${prefix}-${locale}-confirm.png` });
          await confirmation
            .getByRole("button", {
              name: t("デバッグを開始", "Start debugging"),
            })
            .press("Enter");
          if (locale === "en") {
            await Promise.race([
              startReceived.promise,
              setTimeout(5_000, undefined, { ref: false }).then(() =>
                assert.fail("テスト JVM の開始要求が届きませんでした"),
              ),
            ]);
            await page.keyboard.press("Escape");
            await dialog.waitFor({ state: "hidden" });
            sendReply.resolve();
          }
          const run = page.getByRole("region", {
            name: t("Java の実行", "Java run"),
          });
          const status = run.getByRole("status");
          await status
            .and(run.getByText(t("一時停止中", "Paused"), { exact: true }))
            .waitFor({ timeout: 45_000 });
          const runningProgramsTitle = t("実行とデバッグ", "Run and debug");
          await page
            .getByRole("button", { name: runningProgramsTitle, exact: true })
            .click();
          const runningPrograms = page.getByRole("dialog", {
            name: runningProgramsTitle,
          });
          const currentRun = runningPrograms
            .getByRole("button")
            .filter({ hasText: testName });
          await currentRun.getByText(session.cwd, { exact: true }).waitFor();
          await currentRun.getByText("test", { exact: true }).waitFor();
          await currentRun
            .getByText(t("一時停止中", "Paused"), { exact: true })
            .waitFor();
          assert(
            (await currentRun.innerText()).includes(
              t("Gradle テスト デバッグ", "Gradle test debug"),
            ),
          );
          await currentRun.press("Enter");
          await runningPrograms.waitFor({ state: "hidden" });
          await run.and(page.locator(":focus")).waitFor();
          const paused = service.api.javaRunState(session.id);
          assert.equal(paused?.pause?.frames[0].line, debugLine);
          const samples = paused?.pause?.frames[0].variables.find(
            ({ name }) => name === "samples",
          );
          assert(samples?.reference && paused?.pause);
          await run.getByText("amount", { exact: true }).waitFor();
          await run.getByText("-7", { exact: true }).waitFor();
          const variables = run.getByRole("region", {
            name: t("ローカル変数", "Local variables"),
          });
          await variables
            .getByRole("button", {
              name: t("samples を展開", "Expand samples"),
            })
            .press("Enter");
          await variables.getByText("[1]", { exact: true }).waitFor();
          await variables.getByText("19", { exact: true }).waitFor();
          await variables
            .getByRole("button", {
              name: t("samples を折りたたむ", "Collapse samples"),
            })
            .press("Enter");
          await variables
            .getByRole("button", {
              name: t("stages を展開", "Expand stages"),
            })
            .press("Enter");
          await variables
            .getByText(
              t(
                "要素（停止時の内部状態）",
                "Elements (internal state at pause)",
              ),
              {
                exact: true,
              },
            )
            .waitFor();
          await variables.getByText("[1]", { exact: true }).waitFor();
          await variables.getByText('"active"', { exact: true }).waitFor();
          const worker = Number(
            await readFile(
              join(session.cwd, "app/grove-debug-worker.pid"),
              "utf8",
            ),
          );
          const processes = await gradleProcesses(worker);
          if (prefix) {
            await variables
              .getByText('"after"', { exact: true })
              .scrollIntoViewIfNeeded();
            await page.screenshot({ path: `${prefix}-${locale}-paused.png` });
          }
          const resume = run.getByRole("button", {
            name: t("再開", "Resume"),
            exact: true,
          });
          const stop = run.getByRole("button", {
            name: t("停止", "Stop"),
            exact: true,
          });
          if (locale === "ja") {
            const hold = join(session.cwd, "app/grove-debug-resume.hold");
            await writeFile(hold, "");
            try {
              await resume.press("Enter");
              const outcome = status.filter({
                hasText: /^(実行中|実行できませんでした)$/u,
              });
              await outcome.waitFor({ timeout: 8_000 });
              assert.equal(await outcome.textContent(), "実行中");
              assert.equal(await variables.count(), 0);
              assert.deepEqual(
                await service.api.inspectJavaRunValue(
                  session.id,
                  paused.id,
                  paused.pause.id,
                  samples.reference,
                  0,
                ),
                { kind: "stale" },
              );
            } finally {
              await rm(hold, { force: true });
            }
            await status.filter({ hasText: /^終了コード 1$/u }).waitFor();
            assert.match(
              service.api.javaRunState(session.id)?.stdout ?? "",
              /SELECTED TEST/,
            );
            assert.doesNotMatch(
              service.api.javaRunState(session.id)?.stdout ?? "",
              /OTHER METHOD|OTHER PROJECT|PACKAGED TEST|UPPERCASE PACKAGE TEST/,
            );
          } else {
            await stop.press("Enter");
            // Gradle の標準出力にも停止前から "will be stopped" が含まれる。
            await status.filter({ hasText: /^Stopped$/u }).waitFor();
          }
          assert.equal(acceptedStarts, 1);
          for (const [pid, started] of processes) {
            const observed = await linuxProcess(pid);
            assert.notEqual(
              observed?.started,
              started,
              `停止後にも PID ${pid} の Gradle プロセスが残っています`,
            );
          }
          assert.deepEqual(
            await readFile(join(session.cwd, reportPath)),
            reportOnDisk,
          );
        } finally {
          sendReply.resolve();
          await page.close();
        }
      }
    } finally {
      await browser.close();
      await service.shutdown();
      await rm(scratch, { force: true, recursive: true });
    }
  },
);

async function linuxProcess(pid: number) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const [state, parent] = fields;
    if (state !== "Z" && state !== "X")
      return { parent: Number(parent), started: fields[19] };
  } catch (failure) {
    const code = (failure as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ESRCH") throw failure;
  }
}

async function gradleProcesses(worker: number) {
  const observed = new Map<number, string>();
  let pid = worker;
  while (pid !== process.pid && pid > 1) {
    const identity = await linuxProcess(pid);
    assert(identity, `停止中の Gradle JVM PID ${pid} を確認できませんでした`);
    observed.set(pid, identity.started);
    pid = identity.parent;
  }
  assert.equal(pid, process.pid);
  assert(
    observed.size >= 3,
    "テスト JVM と Gradle のデーモン・起動元を確認する",
  );
  return observed;
}
