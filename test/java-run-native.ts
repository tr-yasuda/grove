import { withTestApp } from "./fixtures/closeTestApp.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright";
import { Service } from "../src/service.ts";
import { javaDebugSource, javaRunJdkAvailable } from "./fixtures/javaRun.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

if (!javaRunJdkAvailable()) {
  process.stdout.write(
    "Java の Electron 試験には JDK 17 以降のコンパイラーと JDI が必要です。\n",
  );
  process.exit(0);
}
const root = resolve(import.meta.dirname, "..");
const executablePath: unknown = createRequire(import.meta.url)("electron");
assert(typeof executablePath === "string");
const scratch = await realpath(
  await mkdtemp(join(tmpdir(), "grove-java-native-")),
);
const profile = join(scratch, "profile");
const repo = join(scratch, "repo");
process.env.ADE_WORKTREES = join(scratch, "worktrees");
try {
  await mkdir(profile);
  await mkdir(repo);
  await writeFile(join(repo, "Example.java"), javaDebugSource);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "base");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  const session = await service
    .create(repo, "Java の検証")
    .finally(async () => {
      await service.shutdown();
      service.store.db.close();
    });
  const app = await _electron.launch({
    executablePath,
    args: [root, `--user-data-dir=${profile}`, ...process.argv.slice(2)],
    cwd: root,
    chromiumSandbox: true,
    timeout: 15_000,
  });
  await withTestApp(app, async () => {
    const page = await app.firstWindow();
    page.setDefaultTimeout(24_000);
    await page
      .getByRole("region", { name: "セッション一覧" })
      .getByRole("button", { name: /^Java の検証/ })
      .click();
    await page.getByRole("button", { name: "ファイル", exact: true }).click();
    await page.getByTitle("Example.java", { exact: true }).click();
    await page
      .getByRole("button", { name: "Java を実行またはデバッグ", exact: true })
      .and(page.locator("button:enabled"))
      .press("Enter");
    const dialog = page.getByRole("dialog", {
      name: "Java を実行またはデバッグ",
    });
    await dialog.getByLabel("モード").selectOption("debug");
    await dialog.getByLabel("停止点の行番号").fill("");
    await dialog.getByLabel("引数（JSON 配列）").fill('["最初の引数"]');
    await dialog.getByRole("button", { name: "実行内容を確認" }).click();
    const startJava = dialog.getByRole("button", { name: "実行を開始" });
    const reviewError = dialog.getByRole("alert");
    await startJava.or(reviewError).first().waitFor();
    if (await reviewError.isVisible())
      throw Error(
        `Java の起動確認に失敗しました（${await reviewError.innerText()}）。`,
      );
    await startJava.click();
    const panel = page.getByRole("region", {
      name: "Java の実行",
      exact: true,
    });
    const paused = panel.getByText("一時停止中", { exact: true });
    const debugError = panel.getByRole("alert");
    await paused.or(debugError).first().waitFor();
    if (await debugError.isVisible())
      throw Error(
        `Java の最初の停止点に到達できませんでした（${await debugError.innerText()}）。`,
      );
    await panel
      .getByRole("button", { name: /Example\.main.*Example\.java:6/ })
      .waitFor();
    const variables = panel.getByRole("region", { name: "ローカル変数" });
    await variables.getByRole("button", { name: "args を展開" }).press("Enter");
    await variables.getByText("[0]", { exact: true }).waitFor();
    await variables.getByText('"最初の引数"', { exact: true }).waitFor();
    await panel.getByRole("button", { name: "停止", exact: true }).click();
    await panel.getByText("停止しました", { exact: true }).waitFor();
    await assert.rejects(readFile(join(session.cwd, "observed.txt")), {
      code: "ENOENT",
    });
    process.stdout.write(
      "Electron で停止中の Java の引数を展開し、停止操作で JVM を終了しました。\n",
    );
  });
} finally {
  await rm(scratch, { recursive: true, force: true });
}
