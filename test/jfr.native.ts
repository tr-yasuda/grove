import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { _electron } from "playwright";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { recordJavaExecution } from "./fixtures/jfrRecording.ts";

const xdotool = process.env.GROVE_XDOTOOL ?? "xdotool";
const args = process.argv.slice(2).filter((flag) => flag !== "--if-configured");
if (
  process.argv.includes("--if-configured") &&
  (!process.env.DISPLAY ||
    spawnSync(xdotool, ["version"], { timeout: 3_000 }).status !== 0 ||
    spawnSync("jfr", ["version"], { timeout: 3_000 }).status !== 0)
) {
  process.stdout.write(
    "JDK または X11 の xdotool が見つからないため JFR のネイティブ試験を省略します。\n",
  );
  process.exit(0);
}
const project = resolve(import.meta.dirname, "..");
const electronExecutable: unknown = createRequire(import.meta.url)("electron");
assert(typeof electronExecutable === "string");
const root = realpathSync(mkdtempSync(join(tmpdir(), "grove-jfr-native-")));
const repo = join(root, "repo");
const profile = join(root, "profile");
const downloads = join(root, "recordings");
const recording = join(downloads, "external.jfr");
process.env.ADE_WORKTREES = join(root, "trees");

function x11(...args: string[]) {
  return execFileSync(xdotool, args, {
    encoding: "utf8",
    timeout: 3_000,
  }).trim();
}

async function focusNativePicker() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const found = spawnSync(
      xdotool,
      ["search", "--onlyvisible", "--name", "^JFR 記録を選択$"],
      { encoding: "utf8", timeout: 3_000 },
    );
    if (found.status === 0) {
      const [window] = found.stdout.trim().split("\n");
      x11("windowfocus", "--sync", window);
      return window;
    }
    await delay(100);
  }
  throw Error("Electron のファイル選択ダイアログを X11 で確認できません。");
}

try {
  mkdirSync(repo);
  mkdirSync(profile);
  mkdirSync(downloads);
  const gtkConfig = join(root, "xdg-config", "gtk-3.0");
  mkdirSync(gtkConfig, { recursive: true });
  writeFileSync(
    join(gtkConfig, "settings.ini"),
    "[Settings]\ngtk-dialogs-use-header=0\n",
  );
  recordJavaExecution(root, recording);
  const bytes = readFileSync(recording);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(repo, "init", "-q");
  git(repo, ...testGitIdentity, "commit", "--allow-empty", "-qm", "Initial");
  const service = new Service(join(profile, "grove.sqlite"), () => {});
  let session;
  try {
    session = await service.api.create(repo, "外部 JFR の分析");
  } finally {
    await service.shutdown();
    service.store.db.close();
  }
  const app = await _electron.launch({
    executablePath: electronExecutable,
    args: [
      project,
      `--user-data-dir=${profile}`,
      "--ozone-platform=x11",
      "--xdg-portal-required-version=999",
      ...args,
    ],
    cwd: project,
    env: {
      ...process.env,
      GTK_USE_PORTAL: "0",
      GDK_BACKEND: "x11",
      GTK_THEME: "Adwaita",
      XDG_CONFIG_HOME: join(root, "xdg-config"),
      XDG_DATA_HOME: join(root, "xdg-data"),
    },
    chromiumSandbox: true,
    timeout: 20_000,
  });
  try {
    await app.evaluate(({ app }, directory) => {
      app.setPath("downloads", directory);
    }, downloads);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page
      .getByRole("region", { name: "セッション一覧" })
      .getByRole("button", { name: /^外部 JFR の分析/ })
      .click();
    const refresh = page
      .locator("aside > .tabs")
      .getByTitle("変更を再読み込み");
    assert.equal(
      await refresh.evaluate((button) => {
        const control = button.getBoundingClientRect();
        const tabs = button.parentElement?.getBoundingClientRect();
        return (
          !!tabs && control.left >= tabs.left && control.right <= tabs.right
        );
      }),
      true,
    );
    const jfrEntry = page
      .locator("main > header")
      .getByRole("button", { name: "JFR 記録を開く", exact: true });
    await jfrEntry.click();
    const inspector = page.getByRole("region", { name: "JFR プロファイル" });
    const choose = inspector.getByRole("button", { name: "記録を選んで分析" });
    await choose.click();
    await focusNativePicker();
    x11("key", "--clearmodifiers", "Escape");
    await inspector
      .getByRole("status")
      .filter({ hasText: "分析を中断しました" })
      .waitFor();
    assert.equal(await inspector.getByRole("table").count(), 0);
    await choose.click();
    const chooser = await focusNativePicker();
    // GTK selects the only file in this fixture directory. With header buttons
    // disabled, the native Open button anchors to the lower right of the chooser.
    const size = x11("getwindowgeometry", "--shell", chooser);
    const width = Number(size.match(/^WIDTH=(\d+)$/m)?.[1]);
    const height = Number(size.match(/^HEIGHT=(\d+)$/m)?.[1]);
    assert(width > 90 && height > 44);
    x11(
      "mousemove",
      "--window",
      chooser,
      String(width - 45),
      String(height - 22),
    );
    x11("click", "1");
    try {
      await inspector
        .getByRole("rowheader", { name: /^GrooveProfileFixture.loop/ })
        .waitFor();
    } catch (error) {
      throw Error(await inspector.innerText(), { cause: error });
    }
    await inspector.getByText("external.jfr", { exact: true }).waitFor();
    const pane = await inspector.boundingBox();
    assert(pane && pane.width >= 800);
    const valueRows = await inspector
      .getByLabel("記録の内訳")
      .locator("dd")
      .evaluateAll((values) =>
        values.map((value) => value.getBoundingClientRect().bottom),
      );
    assert.equal(valueRows.length, 4);
    assert.equal(new Set(valueRows).size, 1);
    assert(!(await inspector.innerText()).includes(recording));
    assert(!(await inspector.innerText()).includes("synthetic-private"));
    const screenshot = process.env.GROVE_JFR_SCREENSHOTS;
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-native-ja.png` });
    const jfrDialog = page.getByRole("dialog", { name: "JFR 記録を開く" });
    await jfrDialog.getByRole("button", { name: "JFR を閉じる" }).click();
    await jfrDialog.waitFor({ state: "hidden" });
    assert.equal(
      await jfrEntry.evaluate((button) => document.activeElement === button),
      true,
    );
    assert.deepEqual(readFileSync(recording), bytes);
    assert.equal(git(session.cwd, "status", "--porcelain"), "");
    const recordingObject = git(repo, "hash-object", recording);
    assert.notEqual(
      spawnSync("git", ["cat-file", "-e", recordingObject], { cwd: repo })
        .status,
      0,
    );
    process.stdout.write(
      "Electron のファイル選択、取消し、外部 JFR の分析と Git 未変更を確認しました。\n",
    );
  } finally {
    await app.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
