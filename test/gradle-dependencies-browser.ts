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
import { setTimeout } from "node:timers/promises";
import type { Browser, Locator, Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const gradle = process.env.GROVE_TEST_GRADLE;
assert(
  gradle && isAbsolute(gradle),
  "GROVE_TEST_GRADLE に Gradle 実行ファイルの絶対パスを指定してください。",
);
const temporary = mkdtempSync(join(tmpdir(), "grove-gradle-browser-"));
const repo = join(temporary, "repo");
process.env.ADE_WORKTREES = join(temporary, "worktrees");
process.env.GRADLE_USER_HOME = join(temporary, "gradle-home");
const screenshots = process.env.GROVE_GRADLE_SCREENSHOTS;
let browser: Browser | undefined;
let service: Service | undefined;

async function followReportJump(
  page: Page,
  report: Locator,
  buttonName: string,
  expectedLine: RegExp,
  options?: { startAtHistoryBottom: boolean },
) {
  const button = report.getByRole("button", { name: buttonName, exact: true });
  await button.focus();
  if (options?.startAtHistoryBottom) {
    assert(
      await button.evaluate((element) => {
        const history = element.closest<HTMLElement>('[role="log"]');
        const keyword = element
          .closest("details")
          ?.querySelector("[data-gradle-report-keyword]");
        if (!history || !keyword) return false;
        const edge = history.getBoundingClientRect().bottom;
        history.scrollTop += element.getBoundingClientRect().bottom - edge + 2;
        const buttonBottom = element.getBoundingClientRect().bottom;
        return (
          buttonBottom >= edge - 4 &&
          buttonBottom <= edge &&
          keyword.getBoundingClientRect().top >= edge
        );
      }),
      "履歴の下端にボタンを置き、移動先を表示範囲外にできませんでした。",
    );
  }
  await page.keyboard.press("Enter");
  const line = report.locator(":focus");
  assert.match((await line.textContent()) ?? "", expectedLine);
  assert(
    await line.evaluate((element) => {
      const output = element.closest("pre")?.parentElement;
      const history = element.closest('[role="log"]');
      const keyword = element.querySelector("[data-gradle-report-keyword]");
      if (!output || !history || !keyword) return false;
      const target = keyword.getBoundingClientRect();
      const reportBox = output.getBoundingClientRect();
      const historyBox = history.getBoundingClientRect();
      return (
        target.top >= Math.max(0, reportBox.top, historyBox.top) - 1 &&
        target.bottom <=
          Math.min(window.innerHeight, reportBox.bottom, historyBox.bottom) +
            1 &&
        target.left >= Math.max(0, reportBox.left, historyBox.left) - 1 &&
        target.right <=
          Math.min(window.innerWidth, reportBox.right, historyBox.right) + 1
      );
    }),
    "フォーカスした語が Gradle レポートと履歴の両方の表示範囲に収まりませんでした。",
  );
}

try {
  mkdirSync(join(repo, "app"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, ".gitignore"), ".gradle/\n.gradle-wrapper-runs\n");
  writeFileSync(
    join(repo, "settings.gradle"),
    "rootProject.name = 'gradle-report-fixture'\ninclude('app')\n",
  );
  writeFileSync(
    join(repo, "gradle.properties"),
    "org.gradle.jvmargs=-Xmx256m\n",
  );
  const missingArtifact =
    "missing-dependency-with-a-name-longer-than-the-visible-width-of-the-activity-report";
  writeFileSync(
    join(repo, "app", "build.gradle"),
    `
plugins { id 'java' }
repositories { maven { url = uri(rootProject.file('maven-fixture')) } }
dependencies {
  implementation 'demo:parent:1'
  implementation 'demo:common:1'
  implementation 'demo:${missingArtifact}:1'
  compileOnly 'demo:compile-only:1'
}
if (file('hold-gradle').exists()) {
  file('worker.pid').text = ProcessHandle.current().pid().toString()
  for (def sample in 0..<120) {
    file('ticks').append("tick\\n")
    try { Thread.sleep(200) } catch (InterruptedException ignored) {}
  }
}
`,
  );
  for (const { name, version, requires } of [
    { name: "leaf", version: 1 },
    { name: "common", version: 1, requires: { name: "leaf", version: 1 } },
    { name: "common", version: 2, requires: { name: "leaf", version: 1 } },
    { name: "parent", version: 1, requires: { name: "common", version: 2 } },
    { name: "compile-only", version: 1 },
  ]) {
    const coordinate = join(
      repo,
      "maven-fixture",
      "demo",
      name,
      String(version),
    );
    mkdirSync(coordinate, { recursive: true });
    const dependencies = requires
      ? `<dependencies><dependency><groupId>demo</groupId><artifactId>${requires.name}</artifactId><version>${requires.version}</version></dependency></dependencies>`
      : "";
    writeFileSync(
      join(coordinate, `${name}-${version}.pom`),
      `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>${name}</artifactId><version>${version}</version>${dependencies}</project>`,
    );
  }
  writeFileSync(
    join(repo, "gradlew"),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> .gradle-wrapper-runs\nexec "$GROVE_TEST_GRADLE" --max-workers=1 "$@"\n',
    { mode: 0o755 },
  );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");

  browser = await launchChromium();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const grove = new Service(join(temporary, "profile.sqlite"), (id) => {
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
  service = grove;
  const handlers = {
    ...grove.api,
    pluginCatalog: async () => "[]",
    choose: async () => repo,
    setDialogLanguage: () => {},
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  await page.exposeFunction("invoke", (operation: string, ...args: unknown[]) =>
    dispatchDesktopRequest(handlers, operation, args),
  );
  await page.addInitScript(() => {
    window.grove = {
      invoke: Reflect.get(window, "invoke"),
      on(listener) {
        function update(event: Event) {
          if (event instanceof CustomEvent && typeof event.detail === "string")
            listener(event.detail);
        }
        window.addEventListener("grove-activity", update);
        return () => window.removeEventListener("grove-activity", update);
      },
    };
  });
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.getByTestId("repo").fill(repo);
  await page.getByTestId("create").click();
  await page.getByTestId("prompt").waitFor();
  const [session] = grove.api.list();
  assert(session);

  const launchTasks = page.getByTestId("run-tasks");
  await launchTasks.click();
  const tasks = page.getByRole("dialog", { name: "ビルド・テスト" });
  await tasks.getByRole("combobox", { name: "作業先" }).selectOption("app");
  await tasks.getByRole("button", { name: "Gradle の依存関係" }).click();
  await tasks
    .getByRole("textbox", { name: "Configuration" })
    .fill("runtimeClasspath");
  await tasks.getByRole("button", { name: "実行内容を確認" }).click();
  const command = tasks.getByText(
    /\.\.\/gradlew .* dependencies --configuration=runtimeClasspath/u,
  );
  await command.waitFor();
  assert(!existsSync(join(session.cwd, "app", ".gradle-wrapper-runs")));
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, "gradle-confirm-ja.png") });
  }
  await tasks.getByRole("button", { name: "Gradle を実行する" }).click();
  await tasks.waitFor({ state: "hidden" });
  assert(
    await launchTasks.evaluate((button) => button === document.activeElement),
  );
  const report = page.getByLabel("Gradle の依存関係ツリー");
  const failedDependency = new RegExp(`demo:${missingArtifact}:1 FAILED`, "u");
  await report.getByText(failedDependency).waitFor({ timeout: 90000 });
  const graph = await report
    .getByRole("region", { name: "標準出力" })
    .textContent();
  assert.match(graph ?? "", /^-+\s+Project ':app'/u);
  assert.doesNotMatch(graph ?? "", /Welcome to Gradle/u);
  const startupOutput = report.getByText("Gradle の起動出力", { exact: true });
  await startupOutput.click();
  await report.getByText(/Welcome to Gradle 8\.14\.4/u).waitFor();
  await startupOutput.click();
  assert.match(graph ?? "", /demo:common:1 -> 2 \(\*\)/u);
  assert.match(graph ?? "", /demo:leaf:1/u);
  assert.doesNotMatch(graph ?? "", /demo:compile-only/u);
  if (screenshots) {
    await report.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshots, "gradle-tree-ja.png") });
  }
  await page.setViewportSize({ width: 1280, height: 575 });
  await followReportJump(page, report, "解決失敗へ移動", failedDependency, {
    startAtHistoryBottom: true,
  });
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "gradle-failed-ja.png") });
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.keyboard.press("Control+Alt+k");
  await page
    .getByRole("combobox", { name: "言語 / Language" })
    .selectOption("en");
  await page.locator('html[lang="en"]').waitFor({ state: "attached" });
  const narrowWidth = 440;
  await page.setViewportSize({ width: narrowWidth, height: 870 });
  await page.keyboard.press("Control+Shift+F10");
  const englishTasks = page.getByRole("dialog", { name: "Build & test" });
  await englishTasks
    .getByRole("combobox", { name: "Working directory" })
    .selectOption("app");
  await englishTasks
    .getByRole("button", { name: "Gradle dependencies" })
    .click();
  await englishTasks
    .getByRole("textbox", { name: "Configuration" })
    .fill("runtimeClasspath");
  await englishTasks
    .getByRole("textbox", { name: "Dependency" })
    .fill("demo:common");
  await englishTasks.getByRole("button", { name: "Review command" }).click();
  await englishTasks
    .getByText(
      /\.\.\/gradlew .* dependencyInsight --configuration=runtimeClasspath --dependency=demo:common/u,
    )
    .waitFor();
  const bounds = await englishTasks.locator("section.run-tasks").boundingBox();
  assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= narrowWidth);
  const run = englishTasks.getByRole("button", { name: "Run Gradle" });
  if (screenshots) {
    await run.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshots, "gradle-confirm-en.png") });
  }
  await run.click();
  const insight = page.getByLabel("Gradle dependency insight");
  await insight
    .getByText(/By conflict resolution/u)
    .waitFor({ timeout: 90000 });
  const selected = await insight
    .getByRole("region", { name: "Standard output" })
    .textContent();
  assert.match(selected ?? "", /^demo:common:2/u);
  assert.match(selected ?? "", /demo:common:1 -> 2/u);
  assert.match(selected ?? "", /\\--- demo:parent:1/u);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel("Activity width", { exact: true }).press("End");
  await followReportJump(
    page,
    insight,
    "Go to selection reasons",
    /^ *Selection reasons:/u,
  );
  if (screenshots) {
    await insight.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(screenshots, "gradle-insight-en.png") });
  }
  assert.deepEqual(
    grove.api
      .detail(session.id)
      .events.flatMap(({ jobResult }) => (jobResult ? [jobResult.state] : [])),
    ["completed", "completed"],
  );
  const runs = readFileSync(
    join(session.cwd, "app", ".gradle-wrapper-runs"),
    "utf8",
  )
    .trim()
    .split("\n");
  assert.equal(runs.length, 2);
  for (const args of runs) assert.match(args, /(?:^| )--offline(?: |$)/u);
  if (process.platform === "linux") {
    const module = join(session.cwd, "app");
    writeFileSync(join(module, "hold-gradle"), "");
    await page.keyboard.press("Control+Shift+F10");
    await englishTasks
      .getByRole("combobox", { name: "Working directory" })
      .selectOption("app");
    await englishTasks
      .getByRole("button", { name: "Gradle dependencies" })
      .click();
    await englishTasks
      .getByRole("textbox", { name: "Configuration" })
      .fill("runtimeClasspath");
    await englishTasks.getByRole("button", { name: "Review command" }).click();
    await englishTasks.getByRole("button", { name: "Run Gradle" }).click();
    const ticks = join(module, "ticks");
    const deadline = Date.now() + 90000;
    while (!existsSync(ticks)) {
      assert(Date.now() < deadline, "Gradle の構成処理が開始しませんでした。");
      await setTimeout(50);
    }
    const daemon = Number(readFileSync(join(module, "worker.pid"), "utf8"));
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await stop.click();
    await stop.waitFor({ state: "hidden", timeout: 15000 });
    const stopped = readFileSync(ticks, "utf8");
    await setTimeout(500);
    assert.equal(readFileSync(ticks, "utf8"), stopped);
    try {
      const stat = readFileSync(`/proc/${daemon}/stat`, "utf8");
      assert.equal(stat.slice(stat.lastIndexOf(")") + 2)[0], "Z");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    assert.equal(
      grove.api.detail(session.id).events.findLast((event) => event.jobResult)
        ?.jobResult?.state,
      "interrupted",
    );
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await service?.shutdown();
  service?.store.db.close();
  rmSync(temporary, { recursive: true, force: true });
}
