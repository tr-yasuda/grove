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
import { join } from "node:path";
import type { Browser } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-rerun-browser-"));
const repo = join(scratch, "repo");
process.env.ADE_WORKTREES = join(scratch, "trees");
let browser: Browser | undefined;
let service: Service | undefined;

try {
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "Makefile"), "all:\n\t@cat input.txt >> runs.txt\n");
  writeFileSync(join(repo, "input.txt"), "最初の版\n");
  for (const path of ["packages/api", "packages/web"]) {
    const directory = join(repo, path);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "Makefile"),
      "all:\n\t@cat input.txt >> module-runs.txt\n",
    );
    writeFileSync(join(directory, "input.txt"), path + "\n");
  }
  git("add", "Makefile", "input.txt", "packages");
  git(...testGitIdentity, "commit", "-qm", "base");

  browser = await launchChromium();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const grove = new Service(join(scratch, "state.sqlite"), (id) => {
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
  assert.ok(session);
  const runs = () => readFileSync(join(session.cwd, "runs.txt"), "utf8");
  const rerunButton = (name: string) =>
    page.getByRole("button", { name, exact: true }).first();

  await page.getByTestId("run-tasks").click();
  const tasks = page.getByRole("dialog", { name: "ビルド・テスト" });
  await tasks.getByRole("button", { name: "Make make all" }).click();
  await tasks.getByRole("button", { name: "実行する", exact: true }).click();
  const review = rerunButton("再実行を確認");
  await review.waitFor();
  assert.equal(runs(), "最初の版\n");
  writeFileSync(join(session.cwd, "input.txt"), "現在の版\n");

  await review.click();
  const confirm = page.getByRole("dialog", {
    name: "現在の作業ツリーで再実行",
  });
  await confirm.getByText(session.cwd, { exact: true }).waitFor();
  await confirm.getByText("make all", { exact: true }).waitFor();
  assert.equal(await page.locator(":focus").textContent(), "キャンセル");
  const screenshots = process.env.GROVE_RERUN_SCREENSHOTS;
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({ path: join(screenshots, "rerun-ja.png") });
  }
  await page.keyboard.press("Escape");
  await confirm.waitFor({ state: "hidden" });
  assert.equal(
    await review.evaluate((button) => button === document.activeElement),
    true,
  );
  assert.equal(runs(), "最初の版\n");

  const makefile = join(session.cwd, "Makefile");
  const definition = readFileSync(makefile, "utf8");
  rmSync(makefile);
  await review.click();
  await confirm
    .getByRole("alert")
    .getByText(
      "タスクの定義が変更されています。ビルド・テストから選び直してください。",
      { exact: true },
    )
    .waitFor();
  await confirm
    .getByRole("button", { name: "キャンセル", exact: true })
    .click();
  writeFileSync(makefile, definition);

  // Page past the initial task to exercise navigation and focus on acceptance.
  const activityPageSize = 150;
  for (let index = 0; index <= activityPageSize; index++)
    grove.store.log(session.id, "output", `Fixture activity ${index}`);
  await page.keyboard.press("Control+Alt+k");
  await page
    .getByRole("combobox", { name: "言語 / Language" })
    .selectOption("en");
  await page.locator('html[lang="en"]').waitFor({ state: "attached" });
  await page.setViewportSize({ width: 780, height: 660 });
  const draft = page.getByTestId("prompt");
  await draft.fill("Keep this draft");
  await page
    .getByRole("button", { name: "Earlier activity", exact: true })
    .click();
  await rerunButton("Review rerun").click();
  const englishConfirmation = page.getByRole("dialog", {
    name: "Rerun in the current worktree",
  });
  await englishConfirmation.getByText(session.cwd, { exact: true }).waitFor();
  const bounds = await englishConfirmation.locator("section").boundingBox();
  assert.ok(
    bounds && bounds.x >= 0 && bounds.x + bounds.width <= 780,
    JSON.stringify(bounds),
  );
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "rerun-en.png") });
  await englishConfirmation
    .getByRole("button", { name: "Rerun task", exact: true })
    .click();
  await englishConfirmation.waitFor({ state: "hidden" });
  const activity = page.getByRole("log", { name: "Activity" });
  assert.equal(
    await activity.evaluate((log) => log === document.activeElement),
    true,
  );
  await page
    .getByRole("button", { name: "Latest activity", exact: true })
    .waitFor({ state: "hidden" });
  await rerunButton("Review rerun").waitFor();
  assert.equal(runs(), "最初の版\n現在の版\n");
  assert.equal(await draft.inputValue(), "Keep this draft");

  await rerunButton("Review rerun").click();
  await englishConfirmation.getByText(session.cwd, { exact: true }).waitFor();
  writeFileSync(join(session.cwd, "input.txt"), "確認後の変更\n");
  await englishConfirmation
    .getByRole("button", { name: "Rerun task", exact: true })
    .click();
  await activity
    .getByText(
      "The worktree changed after confirmation. Open the rerun confirmation again.",
      { exact: true },
    )
    .waitFor();
  assert.equal(runs(), "最初の版\n現在の版\n");

  rmSync(join(session.cwd, "Makefile"));
  await rerunButton("Review rerun").click();
  await englishConfirmation
    .getByRole("alert")
    .getByText(
      "This task changed or is no longer available. Choose a task in Build & test.",
      { exact: true },
    )
    .waitFor();
  assert.equal(
    await englishConfirmation
      .getByRole("button", { name: "Rerun task", exact: true })
      .isDisabled(),
    true,
  );
  await englishConfirmation
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  const apiRuns = join(session.cwd, "packages/api/module-runs.txt");
  const webRuns = join(session.cwd, "packages/web/module-runs.txt");
  await page.getByTestId("run-tasks").click();
  const englishTasks = page.getByRole("dialog", { name: "Build & test" });
  const englishModule = englishTasks.getByRole("combobox", {
    name: "Working directory",
  });
  await englishModule.selectOption("packages/api");
  await englishTasks.getByRole("button", { name: "Make make all" }).click();
  await englishTasks
    .getByRole("button", { name: "Add step packages/api · make all" })
    .click();
  await englishModule.selectOption("packages/web");
  await englishTasks
    .getByRole("button", { name: "Run", exact: true })
    .waitFor({ state: "hidden" });
  await englishTasks
    .getByRole("button", { name: "1. packages/api · make all" })
    .click();
  assert.equal(await englishModule.inputValue(), "packages/api");
  const englishBounds = await englishTasks
    .locator("section.run-tasks")
    .boundingBox();
  assert.ok(
    englishBounds &&
      englishBounds.x >= 0 &&
      englishBounds.x + englishBounds.width <= 780,
  );
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "module-tasks-en.png") });
  await englishTasks.getByRole("button", { name: "Run", exact: true }).click();
  await englishTasks.waitFor({ state: "hidden" });
  await activity
    .getByText("Completed · packages/api · make all", { exact: true })
    .waitFor();
  assert.equal(readFileSync(apiRuns, "utf8"), "packages/api\n");
  assert.equal(existsSync(webRuns), false);

  const moduleResult = activity.locator("article").filter({
    has: page.getByText("Completed · packages/api · make all", { exact: true }),
  });
  await moduleResult.getByRole("button", { name: "Review rerun" }).click();
  await englishConfirmation
    .getByText("packages/api", { exact: true })
    .waitFor();
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "module-rerun-en.png") });
  await englishConfirmation
    .getByRole("button", { name: "Rerun task", exact: true })
    .click();
  await moduleResult.nth(1).waitFor();
  assert.equal(readFileSync(apiRuns, "utf8"), "packages/api\npackages/api\n");
  assert.equal(existsSync(webRuns), false);

  await page.keyboard.press("Control+Alt+k");
  await page
    .getByRole("combobox", { name: "言語 / Language" })
    .selectOption("ja");
  await page.locator('html[lang="ja"]').waitFor({ state: "attached" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId("run-tasks").click();
  await tasks
    .getByRole("button", { name: "1. packages/api · make all" })
    .click();
  assert.equal(
    await tasks.getByRole("combobox", { name: "作業先" }).inputValue(),
    "packages/api",
  );
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "module-tasks-ja.png") });
  await page.keyboard.press("Escape");
  await tasks.waitFor({ state: "hidden" });
  assert.equal(
    await page
      .getByTestId("run-tasks")
      .evaluate((button) => button === document.activeElement),
    true,
  );

  rmSync(join(session.cwd, "packages/api/Makefile"));
  await page.getByTestId("run-tasks").click();
  assert.equal(
    await tasks
      .getByRole("button", { name: "1. packages/api · make all" })
      .isDisabled(),
    true,
  );
  await tasks
    .getByRole("combobox", { name: "作業先" })
    .selectOption("packages/web");
  assert.equal(
    await tasks
      .getByRole("button", { name: "1. packages/api · make all" })
      .isDisabled(),
    true,
  );
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
} finally {
  try {
    await service?.shutdown();
    service?.store.db.close();
  } finally {
    await browser?.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}
