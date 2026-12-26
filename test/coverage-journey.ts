import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";

const REPORT = "coverage/lcov.info";
const SOURCE = "totals.mjs";
const SECOND_SOURCE = "手数料  計算.mjs";

export function generateCoverage(fixture: string, worktree: string) {
  mkdirSync(join(fixture, "coverage"), { recursive: true });
  writeFileSync(
    join(fixture, SOURCE),
    "export function total(value) {\n  if (value >= 0) {\n    return value + 1;\n  } else {\n    return 0;\n  }\n}\n",
  );
  writeFileSync(join(fixture, SECOND_SOURCE), "export const fee = 2;\n");
  writeFileSync(
    join(fixture, "totals.test.mjs"),
    `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from './${SOURCE}';\nimport { fee } from './${SECOND_SOURCE}';\ntest('calculates a positive total', () => assert.equal(total(fee), 3));\n`,
  );
  execFileSync(
    process.execPath,
    [
      "--test",
      "--test-concurrency=1",
      "--experimental-test-coverage",
      "--test-coverage-include=*.mjs",
      "--test-coverage-exclude=*.test.mjs",
      "--test-reporter=lcov",
      `--test-reporter-destination=${REPORT}`,
      "totals.test.mjs",
    ],
    { cwd: fixture },
  );
  mkdirSync(join(worktree, "coverage"));
  copyFileSync(join(fixture, REPORT), join(worktree, REPORT));
}

export async function inspectCoverage(page: Page, language: "ja" | "en") {
  const screenshots = process.env.GROVE_COVERAGE_SCREENSHOTS;
  const english = language === "en";
  const t = <T>(ja: T, en: T) => (english ? en : ja);
  const narrow = { width: 390, height: 690 };
  const previous = page.viewportSize();
  if (english) await page.setViewportSize(narrow);
  const launch = page.getByTestId("run-tasks");
  await launch.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: t("ビルド・テスト", "Build & test"),
  });
  const toggle = dialog.getByRole("button", {
    name: t("カバレッジレポート", "Coverage report"),
  });
  await toggle.waitFor();
  assert(await toggle.evaluate((button) => button === document.activeElement));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const reportPath = dialog.getByRole("textbox", {
    name: t("レポートのパス", "Report path"),
  });
  assert(
    await reportPath.evaluate((input) => input === document.activeElement),
  );
  assert.equal(await reportPath.inputValue(), REPORT);

  if (!english) {
    await reportPath.fill("coverage/missing.info");
    await reportPath.press("Enter");
    await dialog
      .getByRole("alert")
      .getByText(/レポートを読み込めませんでした/)
      .waitFor();
    await reportPath.fill(REPORT);
    assert.equal(await dialog.getByRole("alert").count(), 0);
  }
  await reportPath.press("Enter");
  await dialog.getByText(t("2 ファイル", "2 files"), { exact: true }).waitFor();
  const filter = dialog.getByRole("textbox", {
    name: t("ファイル名で絞り込む", "Filter by file name"),
  });
  const second = dialog.getByText(SECOND_SOURCE, { exact: true });
  assert(await second.isVisible());
  assert.equal(await second.innerText(), SECOND_SOURCE);
  if (english) await filter.fill("TOTALS");
  const file = dialog.locator("summary").filter({ hasText: SOURCE });
  await file.press("Enter");
  await dialog
    .getByText(t("未実行の行 5–6", "Uncovered lines: 5–6"), { exact: true })
    .waitFor();
  await dialog
    .getByText(t(/^計測時のソース版は未確認/, /^Source version unverified/))
    .waitFor();
  assert(
    await dialog.locator(".run-tasks").evaluate((panel) => {
      const bounds = panel.getBoundingClientRect();
      return (
        bounds.left >= 0 &&
        bounds.right <= innerWidth &&
        panel.scrollWidth <= panel.clientWidth
      );
    }),
  );
  if (screenshots) {
    mkdirSync(screenshots, { recursive: true });
    await page.screenshot({
      path: join(screenshots, `coverage-${language}.png`),
    });
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(await launch.evaluate((button) => button === document.activeElement));
  if (english && previous) await page.setViewportSize(previous);
}
