import { closeTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { _electron as electron, type Page } from "playwright";
import type { Session } from "../src/store.ts";
import { acquireProfile } from "../src/persistence/lease.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const root = resolve(import.meta.dirname, "..");
const electronPath: unknown = createRequire(import.meta.url)("electron");
assert(typeof electronPath === "string");
const timeout = 15_000;
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "grove-cli-open-")));
const repository = join(scratch, "repo");
const profile = join(scratch, "profile");
const filename = "日本 語.ts";
const firstContent = "const first = 10;\nconst next = '端末の対象';\n";
const screenshotDirectory = process.env.GROVE_CLI_OPEN_SCREENSHOTS;
const env = {
  ...process.env,
  ADE_WORKTREES: join(scratch, "trees"),
};
const electronArguments = [
  process.env.GROVE_CLI_OPEN_APP ?? root,
  `--user-data-dir=${profile}`,
  ...process.argv.slice(2),
];
const command = ["open", "--line", "2", "--column", "7", "--"];
const exec = promisify(execFile);

async function launch(cwd: string, args: string[] = []) {
  assert(typeof electronPath === "string");
  return electron.launch({
    executablePath: electronPath,
    args: [...electronArguments, ...args],
    chromiumSandbox: true,
    cwd,
    timeout,
    env,
  });
}

async function open(cwd: string, args: string[]) {
  assert(typeof electronPath === "string");
  return exec(electronPath, [...electronArguments, ...args], {
    cwd,
    env,
    timeout,
    killSignal: "SIGKILL",
  });
}

async function capture(page: Page, filename: string) {
  if (!screenshotDirectory) return;
  mkdirSync(screenshotDirectory, { recursive: true });
  await page.screenshot({ path: join(screenshotDirectory, filename) });
}

try {
  mkdirSync(repository);
  writeFileSync(
    join(repository, filename),
    "const first = 1;\nconst second = 2;\n",
  );
  for (const args of [
    ["init", "-q"],
    ["add", "."],
    [...testGitIdentity, "commit", "-qm", "base"],
  ])
    execFileSync("git", args, { cwd: repository });
  const app = await launch(root);
  let first: Session;
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(timeout);
    await page
      .getByRole("dialog", { name: "新規セッション" })
      .getByRole("button", { name: "キャンセル", exact: true })
      .click();
    first = await page.evaluate(
      async (repo) =>
        (await window.grove.invoke(
          "create",
          repo,
          "端末で指定するセッション",
        )) as Session,
      repository,
    );
    const second = await page.evaluate(
      async (repo) =>
        (await window.grove.invoke(
          "create",
          repo,
          "表示中のセッション",
        )) as Session,
      repository,
    );
    await page.getByRole("button", { name: /表示中のセッション/ }).click();
    writeFileSync(join(first.cwd, filename), firstContent);
    writeFileSync(
      join(second.cwd, filename),
      "const other = '別の作業ツリー';\n",
    );
    const lines = page.locator(".grove-code .view-line");

    await open(first.cwd, [...command, filename]);
    await lines.filter({ hasText: "端末の対象" }).waitFor();
    await page
      .locator(".grove-code .gc-host :focus")
      .first()
      .waitFor({ state: "attached" });
    await capture(page, "cli-open-ja.png");
    await page.keyboard.insertText("CLI_MARK");
    await lines.filter({ hasText: "CLI_MARKnext" }).waitFor();

    const existingWindow = await app.firstWindow();
    await open(second.cwd, []);
    assert.deepEqual(app.windows(), [existingWindow]);
    await lines.filter({ hasText: "CLI_MARKnext" }).waitFor();
    const unexpectedLease = acquireProfile(join(profile, "grove.lock.sqlite"));
    unexpectedLease?.();
    assert.equal(unexpectedLease, undefined);

    await open(second.cwd, ["open", "--", filename]);
    await page.getByText(/編集中のファイルを保存してから、端末で/).waitFor();
    await lines.filter({ hasText: "CLI_MARKnext" }).waitFor();
    assert.equal(readFileSync(join(first.cwd, filename), "utf8"), firstContent);

    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+z" : "Control+z",
    );
    await lines
      .filter({ hasText: "CLI_MARKnext" })
      .waitFor({ state: "hidden" });

    writeFileSync(
      join(first.cwd, "run.js"),
      "const argument = process.argv[2];\n",
    );
    await open(first.cwd, ["open", "--", "run.js"]);
    const runNode = page.getByRole("button", {
      name: "Node.js を実行またはデバッグ",
    });
    await runNode.click();
    const runDialog = page.getByRole("dialog", {
      name: "Node.js を実行またはデバッグ",
    });
    const runArguments = runDialog.getByRole("textbox", {
      name: "引数（JSON 配列）",
    });
    await runArguments.fill('["keep this argument"]');
    await open(second.cwd, ["open", "--", filename]);
    await runDialog
      .getByRole("alert")
      .filter({ hasText: /開いている画面を閉じてから、端末で/ })
      .waitFor();
    assert.equal(await runArguments.inputValue(), '["keep this argument"]');
    assert(
      await runArguments.evaluate((input) => document.activeElement === input),
    );
    await capture(page, "cli-open-ja-dialog.png");
    await page.keyboard.press("Escape");
    await runDialog.waitFor({ state: "hidden" });
    await page.getByText(/開いている画面を閉じてから、端末で/).waitFor();
    await open(first.cwd, [...command, filename]);
    await lines.filter({ hasText: "端末の対象" }).waitFor();

    await page.getByRole("button", { name: "スクラッチ", exact: true }).click();
    const scratchDialog = page.getByRole("dialog", {
      name: "スクラッチ",
      exact: true,
    });
    await scratchDialog.getByRole("button", { name: "新規スクラッチ" }).click();
    const scratchName = scratchDialog.getByRole("textbox", {
      name: "名前",
      exact: true,
    });
    await scratchName.fill("端末要求の途中で残すスクラッチ");
    await open(second.cwd, ["open", "--", filename]);
    await scratchDialog
      .getByRole("alert")
      .filter({ hasText: /開いている画面を閉じてから、端末で/ })
      .waitFor();
    assert.equal(
      await scratchName.inputValue(),
      "端末要求の途中で残すスクラッチ",
    );
    await scratchDialog
      .getByRole("button", { name: "保存", exact: true })
      .click();
    await scratchDialog
      .getByRole("button", { name: "閉じる", exact: true })
      .last()
      .click();
    await lines.filter({ hasText: "端末の対象" }).waitFor();

    await page.getByRole("button", { name: "Codex の利用量" }).click();
    const usageDialog = page.getByRole("dialog", { name: "Codex の利用量" });
    assert(
      await usageDialog.evaluate(
        (dialog) => dialog.parentElement === document.body,
      ),
    );
    await open(second.cwd, ["open", "--", filename]);
    const portalNotice = /開いている画面を閉じてから、端末で/;
    await usageDialog
      .getByRole("alert")
      .filter({ hasText: portalNotice })
      .waitFor();
    assert.equal(
      await page.getByText(portalNotice).filter({ visible: true }).count(),
      1,
    );
    await capture(page, "cli-open-ja-portal.png");
    await page.keyboard.press("Escape");
    await usageDialog.waitFor({ state: "hidden" });

    const prompt = page.getByTestId("prompt");
    await prompt.fill("端末からの要求を受け取る前の依頼");
    await prompt.evaluate((input) => {
      input.dispatchEvent(
        new CompositionEvent("compositionstart", { bubbles: true }),
      );
    });
    await open(second.cwd, ["open", "--", filename]);
    await page
      .getByRole("alert")
      .filter({
        hasText: /文字の変換を完了してから、端末で/,
      })
      .waitFor();
    assert.equal(await prompt.inputValue(), "端末からの要求を受け取る前の依頼");
    assert(await prompt.evaluate((input) => document.activeElement === input));
    await lines.filter({ hasText: "端末の対象" }).waitFor();
    await capture(page, "cli-open-ja-composing.png");
    await prompt.evaluate((input) => {
      input.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true }),
      );
    });
    await open(second.cwd, ["open", "--", filename]);
    await lines.filter({ hasText: "別の作業ツリー" }).waitFor();
    await open(first.cwd, [...command, filename]);
    await lines.filter({ hasText: "端末の対象" }).waitFor();
    assert.equal(await prompt.inputValue(), "端末からの要求を受け取る前の依頼");

    const alias = join(second.cwd, "別ツリーへのリンク.ts");
    symlinkSync(join(first.cwd, filename), alias);
    await open(second.cwd, ["open", "--", alias]);
    await page
      .getByText(/Grove のセッションの作業ツリー内にあるファイル/)
      .waitFor();
    await lines.filter({ hasText: "端末の対象" }).waitFor();

    await open(second.cwd, ["open", "--line", "40", "--", filename]);
    await page.getByText(/ファイルと行・列を確認してください/).waitFor();
    await lines.filter({ hasText: "端末の対象" }).waitFor();

    writeFileSync(join(second.cwd, "診断.db"), "保存されたテキスト");
    await open(second.cwd, ["open", "--", "診断.db"]);
    await lines.filter({ hasText: "保存されたテキスト" }).waitFor();

    writeFileSync(join(first.cwd, "unicode.txt"), "😀x");
    await open(first.cwd, ["open", "--column", "2", "--", "unicode.txt"]);
    await page.getByText(/ファイルと行・列を確認してください/).waitFor();
    await lines.filter({ hasText: "保存されたテキスト" }).waitFor();

    await assert.rejects(
      open(first.cwd, ["open", "--line", "0", filename]),
      (error: unknown) => {
        const result = error as { code?: number; stderr?: string };
        return (
          result.code === 2 &&
          result.stderr?.includes("Usage: grove open") === true
        );
      },
    );

    await page.getByTestId("settings").click();
    await Promise.all([
      page.waitForEvent("domcontentloaded"),
      page
        .getByRole("combobox", { name: "言語 / Language" })
        .selectOption("en"),
    ]);
    await page.locator("html[lang=en]").waitFor({ state: "attached" });
    await page.setViewportSize({ width: 920, height: 690 });

    await open(first.cwd, ["open", "--", "run.js"]);
    await page.getByRole("button", { name: "Run or debug Node.js" }).click();
    const englishRun = page.getByRole("dialog", {
      name: "Run or debug Node.js",
    });
    const englishArguments = englishRun.getByRole("textbox", {
      name: "Arguments (JSON array)",
    });
    await englishArguments.fill('["preserve this input"]');
    await open(second.cwd, ["open", "--", filename]);
    await englishRun
      .getByRole("alert")
      .filter({
        hasText: /Close the open dialog, then run the same command again/,
      })
      .waitFor();
    assert.equal(
      await englishArguments.inputValue(),
      '["preserve this input"]',
    );
    assert(
      await englishArguments.evaluate(
        (input) => document.activeElement === input,
      ),
    );
    await capture(page, "cli-open-en-dialog.png");
    const operationError = page.getByRole("button", {
      name: /Could not save session changes/,
    });
    const desktopAlert = page.getByRole("alert").filter({
      hasText: /Close the open dialog, then run the same command again/,
    });
    async function checkStackedNotices(screenshot: string) {
      await page.evaluate(() => {
        window.dispatchEvent(
          new PromiseRejectionEvent("unhandledrejection", {
            promise: Promise.resolve(),
            reason: Error("Could not save session changes"),
          }),
        );
      });
      await operationError.waitFor();
      const desktopNotice = desktopAlert.locator("..");
      const [operationBounds, desktopBounds, stackBounds] = await Promise.all([
        operationError.boundingBox(),
        desktopNotice.boundingBox(),
        desktopNotice.locator("..").boundingBox(),
      ]);
      await capture(page, screenshot);
      assert(operationBounds && desktopBounds && stackBounds);
      assert(
        operationBounds.y + operationBounds.height < desktopBounds.y,
        JSON.stringify({ operationBounds, desktopBounds }),
      );
      const viewport = page.viewportSize();
      assert(viewport && operationBounds.y >= 0);
      assert(desktopBounds.y + desktopBounds.height <= viewport.height);
      assert(operationBounds.y >= stackBounds.y);
      assert(
        desktopBounds.y + desktopBounds.height <=
          stackBounds.y + stackBounds.height,
      );
    }
    await checkStackedNotices("cli-open-en-dialog-notices.png");
    await operationError.click();
    await desktopAlert.waitFor();
    await englishArguments.focus();
    await page.keyboard.press("Escape");
    await englishRun.waitFor({ state: "hidden" });
    await desktopAlert.waitFor();
    await checkStackedNotices("cli-open-en-notices.png");
    await operationError.click();
    await desktopAlert.waitFor();
    await open(second.cwd, ["open", "--", "診断.db"]);
    await lines.filter({ hasText: "保存されたテキスト" }).waitFor();

    await open(repository, ["open", "--", filename]);
    await page
      .getByText(/Specify a file in a Grove session worktree/)
      .waitFor();
    await capture(page, "cli-open-en-rejected.png");
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1;
    });
    await closeTestApp(app);
  }

  const coldStart = await launch(first.cwd, [...command, filename]);
  try {
    const page = await coldStart.firstWindow();
    await page
      .locator(".grove-code .view-line")
      .filter({ hasText: "端末の対象" })
      .waitFor({ timeout });
    await capture(page, "cli-open-en-cold.png");
  } finally {
    await closeTestApp(coldStart);
  }
  process.stdout.write(
    "端末から起動中・終了中の Grove を開き、対象行と保護条件を確認しました。\n",
  );
} finally {
  rmSync(scratch, { force: true, recursive: true });
}
