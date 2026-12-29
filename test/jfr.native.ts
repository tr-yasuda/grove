import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  linkSync,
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
import { _electron, type Locator } from "playwright";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  readFixtureSamples,
  recordJfrComparison,
} from "./fixtures/jfrComparisonRecording.ts";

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
const recordingName = "external.jfr";
const recording = join(downloads, recordingName);
const secondDirectory = join(root, "comparison");
const secondRecording = join(secondDirectory, recordingName);
const brokenDirectory = join(root, "broken");
const linkedDirectory = join(root, "linked");
process.env.ADE_WORKTREES = join(root, "trees");

function x11(...args: string[]) {
  return execFileSync(xdotool, args, {
    encoding: "utf8",
    timeout: 3_000,
  }).trim();
}

async function focusNativePicker(title: string) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const found = spawnSync(
      xdotool,
      ["search", "--onlyvisible", "--name", `^${title}$`],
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

async function openOnlyFileInNativePicker(title = "JFR 記録を選択") {
  const chooser = await focusNativePicker(title);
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
}

type ExpectedRecording = {
  samples: number;
  signature: string;
  inStack: number;
};

function numericValue(text: string) {
  return Number.parseFloat(text.replace("−", "-").replaceAll(",", ""));
}

async function verifyComparison(
  comparison: Locator,
  expected: readonly [ExpectedRecording, ExpectedRecording],
  english: boolean,
) {
  const labels = english
    ? ["Baseline recording", "Comparison recording"]
    : ["基準記録", "比較記録"];
  const unobserved = english ? "Not observed" : "未観測";
  for (const [index, { samples }] of expected.entries()) {
    const summary = comparison.getByRole("region", { name: labels[index] });
    await summary.getByText(recordingName, { exact: true }).waitFor();
    assert.equal(
      numericValue(await summary.locator("dd").first().innerText()),
      samples,
    );
  }

  await comparison
    .getByRole("button", { name: english ? "In stack" : "経路内", exact: true })
    .press("Enter");
  const search = comparison.getByRole("searchbox");
  for (const [index, { signature, inStack, samples }] of expected.entries()) {
    await search.fill(signature);
    const method = comparison.getByRole("rowheader", {
      name: signature,
      exact: true,
    });
    await method.waitFor();
    const cells = await method.locator("..").getByRole("cell").allInnerTexts();
    assert.equal(cells.length, 3);
    assert.equal(cells[1 - index], unobserved);
    const [visibleCount, visibleShare] = cells[index].split("\n");
    assert.equal(numericValue(visibleCount), inStack);
    const share = (inStack / samples) * 100;
    assert(Math.abs(numericValue(visibleShare) - share) < 0.0051, visibleShare);
    const difference = index === 0 ? -share : share;
    assert(Math.abs(numericValue(cells[2]) - difference) < 0.0051, cells[2]);
  }
}

try {
  mkdirSync(repo);
  mkdirSync(profile);
  mkdirSync(downloads);
  mkdirSync(secondDirectory);
  mkdirSync(brokenDirectory);
  mkdirSync(linkedDirectory);
  const gtkConfig = join(root, "xdg-config", "gtk-3.0");
  mkdirSync(gtkConfig, { recursive: true });
  writeFileSync(
    join(gtkConfig, "settings.ini"),
    "[Settings]\ngtk-dialogs-use-header=0\n",
  );
  recordJfrComparison(root, recording, secondRecording);
  const bytes = readFileSync(recording);
  const secondBytes = readFileSync(secondRecording);
  assert.notDeepEqual(bytes, secondBytes);
  writeFileSync(join(brokenDirectory, "broken.jfr"), bytes.subarray(0, 57));
  const linkedOriginal = join(root, "linked-original.jfr");
  writeFileSync(linkedOriginal, secondBytes);
  linkSync(linkedOriginal, join(linkedDirectory, "hard-link.jfr"));
  const baselineSamples = readFixtureSamples(recording);
  const comparisonSamples = readFixtureSamples(secondRecording);
  const baselineSignature = "ComparisonFixture.variant()V";
  const comparisonSignature = "ComparisonFixture.variant(J)V";
  assert(!baselineSamples.some((stack) => stack.includes(comparisonSignature)));
  assert(!comparisonSamples.some((stack) => stack.includes(baselineSignature)));
  const expected = [
    {
      signature: baselineSignature,
      samples: baselineSamples.length,
      inStack: baselineSamples.filter((stack) =>
        stack.includes(baselineSignature),
      ).length,
    },
    {
      signature: comparisonSignature,
      samples: comparisonSamples.length,
      inStack: comparisonSamples.filter((stack) =>
        stack.includes(comparisonSignature),
      ).length,
    },
  ] as const;
  assert(expected.every(({ inStack }) => inStack > 10));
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
    const setDownloadDirectory = (directory: string) =>
      app.evaluate(({ app }, selected) => {
        app.setPath("downloads", selected);
      }, directory);
    await setDownloadDirectory(downloads);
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
    await focusNativePicker("JFR 記録を選択");
    x11("key", "--clearmodifiers", "Escape");
    await inspector
      .getByRole("status")
      .filter({ hasText: "分析を中断しました" })
      .waitFor();
    assert.equal(await inspector.getByRole("table").count(), 0);
    await choose.click();
    await openOnlyFileInNativePicker();
    try {
      await inspector
        .getByRole("rowheader", { name: /^ComparisonFixture.hotspot/ })
        .waitFor();
    } catch (error) {
      throw Error(await inspector.innerText(), { cause: error });
    }
    await inspector.getByText(recordingName, { exact: true }).waitFor();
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
    const compare = inspector.getByRole("button", {
      name: "比較する記録を選ぶ",
    });
    await setDownloadDirectory(secondDirectory);
    await compare.press("Enter");
    await openOnlyFileInNativePicker();
    const comparison = inspector.getByRole("region", {
      name: "実行サンプルの比較",
    });
    await verifyComparison(comparison, expected, false);

    const search = comparison.getByRole("searchbox");
    await compare.press("Enter");
    await focusNativePicker("JFR 記録を選択");
    x11("key", "--clearmodifiers", "Escape");
    await inspector
      .getByRole("status")
      .filter({
        hasText: /分析を中断しました。.*前回の比較結果を表示しています/,
      })
      .waitFor();
    assert.equal(await search.inputValue(), comparisonSignature);

    await setDownloadDirectory(brokenDirectory);
    await compare.press("Enter");
    await openOnlyFileInNativePicker();
    await inspector
      .getByRole("alert")
      .filter({
        hasText:
          /JFR 記録を読み取れませんでした。.*前回の比較結果を表示しています/,
      })
      .waitFor();
    assert.equal(await search.inputValue(), comparisonSignature);

    await setDownloadDirectory(linkedDirectory);
    await compare.press("Enter");
    await openOnlyFileInNativePicker();
    await inspector
      .getByRole("alert")
      .filter({
        hasText:
          /JFR ファイルを開けませんでした。.*ハードリンク.*前回の比較結果を表示しています/,
      })
      .waitFor();
    assert.equal(await search.inputValue(), comparisonSignature);
    await verifyComparison(comparison, expected, false);
    assert(!(await inspector.innerText()).includes(secondRecording));
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-native-comparison-ja.png` });
    await comparison
      .getByRole("button", { name: "基準の分析に戻る" })
      .press("Enter");
    await comparison.waitFor({ state: "hidden" });
    assert.equal(
      await compare.evaluate((button) => button === document.activeElement),
      true,
    );

    const jfrDialog = page.getByRole("dialog", { name: "JFR 記録を開く" });
    await jfrDialog.getByRole("button", { name: "JFR を閉じる" }).click();
    await jfrDialog.waitFor({ state: "hidden" });
    assert.equal(
      await jfrEntry.evaluate((button) => document.activeElement === button),
      true,
    );
    await page.getByTestId("settings").click();
    await page
      .getByRole("combobox", { name: "言語 / Language" })
      .selectOption("en");
    await page
      .getByRole("region", { name: "Session list" })
      .getByRole("button", { name: /^外部 JFR の分析/ })
      .click();
    await page
      .getByRole("button", { name: "Open JFR recording", exact: true })
      .press("Enter");
    const english = page.getByRole("region", { name: "JFR profile" });
    await setDownloadDirectory(downloads);
    await english
      .getByRole("button", { name: "Choose recording", exact: true })
      .press("Enter");
    await openOnlyFileInNativePicker("Choose a JFR recording");
    await setDownloadDirectory(secondDirectory);
    await english
      .getByRole("button", { name: "Choose recording to compare" })
      .press("Enter");
    await openOnlyFileInNativePicker("Choose a JFR recording");
    const englishComparison = english.getByRole("region", {
      name: "Execution sample comparison",
    });
    await verifyComparison(englishComparison, expected, true);
    await english
      .getByRole("button", { name: "Choose recording to compare" })
      .press("Enter");
    await focusNativePicker("Choose a JFR recording");
    x11("key", "--clearmodifiers", "Escape");
    await english
      .getByRole("status")
      .filter({
        hasText:
          "Analysis cancelled. The previous comparison is still displayed.",
      })
      .waitFor();
    assert.equal(
      await englishComparison.getByRole("searchbox").inputValue(),
      comparisonSignature,
    );
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-native-comparison-en.png` });
    await setDownloadDirectory(linkedDirectory);
    await english
      .getByRole("button", { name: "Choose recording to compare" })
      .press("Enter");
    await openOnlyFileInNativePicker("Choose a JFR recording");
    await english
      .getByRole("alert")
      .filter({
        hasText:
          /Could not open the JFR file\..*hard link.*The previous comparison is still displayed/,
      })
      .waitFor();
    assert.equal(
      await englishComparison.getByRole("searchbox").inputValue(),
      comparisonSignature,
    );
    if (screenshot)
      await page.screenshot({
        path: `${screenshot}-native-linked-comparison-en.png`,
      });
    assert.deepEqual(readFileSync(recording), bytes);
    assert.deepEqual(readFileSync(secondRecording), secondBytes);
    assert.equal(git(session.cwd, "status", "--porcelain"), "");
    for (const file of [recording, secondRecording]) {
      const recordingObject = git(repo, "hash-object", file);
      assert.notEqual(
        spawnSync("git", ["cat-file", "-e", recordingObject], { cwd: repo })
          .status,
        0,
      );
    }
    process.stdout.write(
      "Electron の日英表示で同名2記録の比較を JDK の集計と照合し、破損・リンク・取消し後の比較結果と Git 未変更を確認しました。\n",
    );
  } finally {
    await app.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
