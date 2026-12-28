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
    await page
      .getByRole("dialog", { name: "新規セッション" })
      .getByRole("button", { name: "キャンセル", exact: true })
      .click();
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
    await page.getByText(/開いている画面を閉じてから、端末で/).waitFor();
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

    await open(repository, ["open", "--", filename]);
    await page
      .getByText(/Specify a file in a Grove session worktree/)
      .waitFor();
    await capture(page, "cli-open-en-rejected.png");
  } finally {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1;
    });
    await app.close();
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
    await coldStart.close();
  }
  process.stdout.write(
    "端末から起動中・終了中の Grove を開き、対象行と保護条件を確認しました。\n",
  );
} finally {
  rmSync(scratch, { force: true, recursive: true });
}
