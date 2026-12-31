import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const gradle = process.env.GROVE_TEST_GRADLE;
const screenshots = process.env.GROVE_GRADLE_TASK_SCREENSHOTS;
const application = new URL("../dist/index.html", import.meta.url).href;
const waitMs = 15000;

function makeProject(repo: string) {
  mkdirSync(join(repo, "app"), { recursive: true });
  writeFileSync(join(repo, "settings.gradle"), "include 'app'\n");
  writeFileSync(join(repo, "input.txt"), "current\n");
  // 各実行で JVM を起動し直すため、試験用の短命な JVM は段階的コンパイルを C1 に限定する。
  writeFileSync(
    join(repo, "gradle.properties"),
    "org.gradle.jvmargs=-Xmx256m -XX:TieredStopAtLevel=1\n",
  );
  writeFileSync(
    join(repo, ".gitignore"),
    ".gradle/\nwrapper.log\nconfiguration.log\nresult.log\nworker.pid\nworker.log\ndetached.pid\ndetached.log\nrelease-detached\n",
  );
  writeFileSync(
    join(repo, "gradlew"),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> wrapper.log\nJAVA_OPTS=-XX:TieredStopAtLevel=1 exec "$GROVE_TEST_GRADLE" --offline --max-workers=1 "$@"\n',
    { mode: 0o700 },
  );
  writeFileSync(
    join(repo, "app", "build.gradle"),
    `
file('configuration.log').append('configured\\n')
tasks.register('prepareRules') {
    doLast { file('result.log').append('prepare\\n') }
}
tasks.register('verifyRules') {
    dependsOn 'prepareRules'
    doLast { file('result.log').append(rootProject.file('input.txt').text) }
}
tasks.register('holdVerification') {
    doLast {
        file('worker.pid').text = ProcessHandle.current().pid().toString()
        for (int tick = 0; tick < 120; tick++) {
            file('worker.log').append('running\\n')
            Thread.sleep(100)
        }
    }
}
tasks.register('detachVerification') {
    doLast {
        def helper = new ProcessBuilder('setsid', 'sh', '-c', '''
trap "" TERM
count=0
while [ "$count" -lt 200 ] && [ ! -e release-detached ]; do
    printf 'running\\n' >> detached.log
    count=$((count + 1))
    sleep 0.1
done
''')
            .directory(projectDir)
            .redirectInput(new File('/dev/null'))
            .redirectOutput(new File('/dev/null'))
            .redirectError(new File('/dev/null'))
            .start()
        file('detached.pid').text = helper.pid().toString()
        Thread.sleep(750)
    }
}
`,
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
}

function assertExited(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    assert.equal(stat.slice(stat.lastIndexOf(")") + 2)[0], "Z");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

test(
  "Gradle タスクを日英の確認画面で実行し、版の変更、略称、再実行、中断を確かめる",
  {
    skip:
      !(process.platform === "linux" && gradle && isAbsolute(gradle)) &&
      "Linux で GROVE_TEST_GRADLE に Gradle 実行ファイルの絶対パスを指定してください。",
  },
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), "grove-gradle-task-browser-"));
    const repo = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    process.env.GRADLE_USER_HOME = join(scratch, "gradle");
    const browser = await launchChromium();
    const page = await browser.newPage({
      viewport: { width: 1280, height: 860 },
    });
    const service = new Service(join(scratch, "profile.sqlite"), (id) => {
      void page
        .evaluate(
          (session) =>
            window.dispatchEvent(
              new CustomEvent("grove-activity", { detail: session }),
            ),
          id,
        )
        .catch(() => {});
    });
    const delayedRerun = {
      received: deferred<void>(),
      release: deferred<void>(),
      cancelled: deferred<void>(),
    };
    let delayNextRerun = false;
    let delayedConfirmation: string | undefined;
    let releaseDetached: string | undefined;
    try {
      makeProject(repo);
      page.setDefaultTimeout(waitMs);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const handlers = {
        ...service.api,
        pluginCatalog: async () => "[]",
        choose: async () => repo,
        setDialogLanguage: () => {},
        flushDraftStorage: () => {},
        reloadRenderer: async () => {},
        terminal: async () => {},
        input: () => {},
        terminalDrained: () => {},
      };
      await page.exposeFunction(
        "invoke",
        async (operation: string, ...args: unknown[]) => {
          if (operation === "previewTaskRerun" && delayNextRerun) {
            delayNextRerun = false;
            const preview = await dispatchDesktopRequest(
              handlers,
              operation,
              args,
            );
            assert(preview?.confirmation);
            delayedConfirmation = preview.confirmation;
            delayedRerun.received.resolve();
            await delayedRerun.release.promise;
            return preview;
          }
          const result = await dispatchDesktopRequest(
            handlers,
            operation,
            args,
          );
          if (
            operation === "cancelGradleConfirmation" &&
            delayedConfirmation &&
            args[1] === delayedConfirmation
          )
            delayedRerun.cancelled.resolve();
          return result;
        },
      );
      await page.addInitScript(() => {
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
            return () => window.removeEventListener("grove-activity", update);
          },
        };
      });
      await page.goto(application);
      await page.getByTestId("repo").fill(repo);
      await page.getByTestId("create").click();
      await page.getByTestId("prompt").waitFor();
      const [session] = service.api.list();
      assert(session);
      const file = (name: string) => join(session.cwd, "app", name);
      releaseDetached = file("release-detached");
      const result = () => readFileSync(file("result.log"), "utf8");
      const taskEvents = () =>
        service.api
          .detail(session.id)
          .events.flatMap(({ jobResult }) => (jobResult ? [jobResult] : []));
      const journal = page.getByRole("log");
      const openTasks = page.getByTestId("run-tasks");
      const taskPath = ":app:verifyRules";

      async function review(locale: "ja" | "en", path: string) {
        const t = <T>(ja: T, en: T) => (locale === "ja" ? ja : en);
        await openTasks.click();
        const dialog = page.getByRole("dialog", {
          name: t("ビルド・テスト", "Build & test"),
        });
        await dialog
          .getByRole("combobox", { name: t("作業先", "Working directory") })
          .selectOption("app");
        await dialog
          .getByRole("button", {
            name: t("Gradle タスク", "Gradle task"),
            exact: true,
          })
          .click();
        const input = dialog.getByRole("textbox", {
          name: t("完全修飾タスクパス", "Full task path"),
        });
        await input.fill(path);
        // 履歴に結果が出てもチェックポイントの保存中は Enter で送信できない。
        await dialog
          .getByRole("button", {
            name: t("実行内容を確認", "Review command"),
            exact: true,
            disabled: false,
          })
          .waitFor();
        await input.press("Enter");
        const run = dialog.getByRole("button", {
          name: t("Gradle タスクを実行", "Run Gradle task"),
          exact: true,
        });
        await run.waitFor();
        await dialog.getByText(/\.\.\/gradlew .*--init-script/u).waitFor();
        await dialog
          .getByText(
            t(
              /Git の無視対象の追加設定/u,
              /excludes ignored configuration files/u,
            ),
          )
          .waitFor();
        await dialog
          .getByText(t(/macOS で別セッション/u, /separate macOS session/u))
          .waitFor();
        return { dialog, run };
      }

      const stale = await review("ja", taskPath);
      assert(!existsSync(file("wrapper.log")));
      assert(!existsSync(file("configuration.log")));
      await stale.run.scrollIntoViewIfNeeded();
      if (screenshots) {
        mkdirSync(screenshots, { recursive: true });
        await page.screenshot({
          path: join(screenshots, "gradle-task-ja.png"),
        });
      }
      writeFileSync(join(session.cwd, "input.txt"), "after confirmation\n");
      await stale.run.click();
      await stale.dialog.waitFor({ state: "hidden" });
      await journal.getByText(/確認後に作業ツリーが変わりました/u).waitFor();
      assert(!existsSync(file("configuration.log")));
      assert(!existsSync(file("wrapper.log")));
      const selected = await review("ja", taskPath);
      await selected.run.click();
      await journal.getByText(/^完了 · app · .* :app:verifyRules$/u).waitFor();
      const expectedResult = "prepare\nafter confirmation\n";
      assert.equal(result(), expectedResult);
      assert.equal(taskEvents().at(-1)?.gradleTask?.taskPath, taskPath);

      await page.keyboard.press("Control+Alt+k");
      await page
        .getByRole("combobox", { name: "言語 / Language" })
        .selectOption("en");
      await page.locator('html[lang="en"]').waitFor({ state: "attached" });
      const narrowWidth = 620;
      await page.setViewportSize({ width: narrowWidth, height: 740 });
      const reviewRerun = journal.getByRole("button", {
        name: "Review rerun",
        exact: true,
      });
      const rerun = page.getByRole("dialog", {
        name: "Rerun in the current worktree",
      });
      delayNextRerun = true;
      await reviewRerun.click();
      await Promise.race([
        delayedRerun.received.promise,
        setTimeout(waitMs, undefined, { ref: false }).then(() =>
          assert.fail("再実行の確認を受け取れませんでした。"),
        ),
      ]);
      await rerun.getByRole("button", { name: "Cancel", exact: true }).click();
      const fresh = await review("en", taskPath);
      delayedRerun.release.resolve();
      await Promise.race([
        delayedRerun.cancelled.promise,
        setTimeout(waitMs, undefined, { ref: false }).then(() =>
          assert.fail("古い再実行の承認が取り消されませんでした。"),
        ),
      ]);
      assert(await fresh.run.isEnabled());
      await page.keyboard.press("Escape");
      await fresh.dialog.waitFor({ state: "hidden" });

      await reviewRerun.click();
      await rerun.getByText(/\.\.\/gradlew .* :app:verifyRules$/u).waitFor();
      assert.equal(
        await rerun
          .getByText(/may run dependencies and finalizer tasks/u)
          .count(),
        1,
      );
      await rerun
        .getByRole("button", { name: "Rerun task", exact: true })
        .click();
      await journal
        .getByText(/^Completed · app · .* :app:verifyRules$/u)
        .nth(1)
        .waitFor();
      assert.equal(result(), expectedResult.repeat(2));
      assert.deepEqual(
        taskEvents().map(({ gradleTask }) => gradleTask),
        [
          { modulePath: "app", taskPath },
          { modulePath: "app", taskPath },
        ],
      );

      const alias = await review("en", ":app:verR");
      assert.equal(
        readFileSync(file("configuration.log"), "utf8"),
        "configured\n".repeat(2),
      );
      const bounds = await alias.dialog
        .locator("section.run-tasks")
        .boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= narrowWidth);
      if (screenshots) {
        await alias.run.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(screenshots, "gradle-task-en.png"),
        });
      }
      await alias.run.click();
      await journal.getByText(/^Failed · app · .* :app:verR$/u).waitFor();
      assert.equal(result(), expectedResult.repeat(2));
      assert.equal(
        readFileSync(file("configuration.log"), "utf8"),
        "configured\n".repeat(3),
      );

      await (await review("en", ":app:holdVerification")).run.click();
      const deadline = performance.now() + waitMs;
      while (!existsSync(file("worker.log"))) {
        assert(
          performance.now() < deadline,
          "Gradle のタスクが開始しませんでした。",
        );
        await setTimeout(50);
      }
      const daemon = Number(readFileSync(file("worker.pid"), "utf8"));
      const stop = page.getByRole("button", { name: "Stop", exact: true });
      await stop.click();
      await journal
        .getByText(/^Interrupted · app · .* :app:holdVerification$/u)
        .waitFor();
      const stopped = readFileSync(file("worker.log"), "utf8");
      await setTimeout(250);
      assert.equal(readFileSync(file("worker.log"), "utf8"), stopped);
      assertExited(daemon);

      await (await review("en", ":app:detachVerification")).run.click();
      const pendingWorkers = journal.getByText(
        /The Gradle launcher has exited.*Select Stop to end tracked processes.*detached before tracking began may remain/u,
      );
      await pendingWorkers.waitFor();
      const stopFits = await stop.evaluate((button) => {
        const composer = button.closest(".composer")?.getBoundingClientRect();
        const label = Array.from(button.childNodes).find(
          (node) =>
            node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        );
        if (!composer || !label) return false;
        const range = document.createRange();
        range.selectNode(label);
        const labelBounds = range.getBoundingClientRect();
        const buttonBounds = button.getBoundingClientRect();
        return (
          buttonBounds.left >= composer.left &&
          buttonBounds.right <= composer.right &&
          labelBounds.left >= buttonBounds.left &&
          labelBounds.right <= buttonBounds.right
        );
      });
      assert(stopFits, "620px 幅で Stop のラベルがボタン内に表示されません。");
      assert(
        !taskEvents().some(
          ({ gradleTask }) =>
            gradleTask?.taskPath === ":app:detachVerification",
        ),
      );
      const helper = Number(readFileSync(file("detached.pid"), "utf8"));
      assert(Number.isInteger(helper) && helper > 1);
      if (screenshots) {
        await pendingWorkers.scrollIntoViewIfNeeded();
        await page.screenshot({
          path: join(screenshots, "gradle-task-worker-en.png"),
        });
      }
      await stop.click();
      await journal
        .getByText(/^Interrupted · app · .* :app:detachVerification$/u)
        .waitFor();
      const ended = readFileSync(file("detached.log"), "utf8");
      await setTimeout(250);
      assert.equal(readFileSync(file("detached.log"), "utf8"), ended);
      assertExited(helper);
      assert.deepEqual(errors, []);
    } finally {
      delayedRerun.release.resolve();
      if (releaseDetached) writeFileSync(releaseDetached, "");
      try {
        await service.shutdown();
        service.store.db.close();
      } finally {
        await browser.close();
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  },
);
