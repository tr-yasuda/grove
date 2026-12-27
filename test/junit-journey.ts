import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";

const REPORT_PATH = "junit-results/report.xml";
const OVERSIZED_REPORT_PATH = "junit-results/oversized.xml";

export function generateJUnitReport(fixture: string, worktree: string) {
  mkdirSync(fixture, { recursive: true });
  mkdirSync(join(worktree, "junit-results"));
  writeFileSync(
    join(fixture, "invoice.test.mjs"),
    `import assert from "node:assert/strict";
import { test } from "node:test";
test("acceptsPositiveInvoice", () => assert.equal(1 + 5, 6));
test("rejectsNegativeAmount", () => assert.ok(false, "amount must be positive"));
test("refreshesExchangeRates", { skip: "network disabled" }, () => {});`,
  );
  const report = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=junit", "invoice.test.mjs"],
    {
      cwd: fixture,
      encoding: "utf8",
      // The fixture runs its own test runner, even if its caller is a test file.
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    },
  );
  assert.ifError(report.error);
  assert.equal(report.status, 1, report.stderr);
  assert.match(report.stdout, /<failure.*amount must be positive/);
  writeFileSync(join(worktree, REPORT_PATH), report.stdout);
  const externalFile = join(fixture, "outside.xml");
  writeFileSync(externalFile, report.stdout);
  symlinkSync(externalFile, join(worktree, "junit-results", "external.xml"));
  const oversizedReport = join(worktree, OVERSIZED_REPORT_PATH);
  writeFileSync(oversizedReport, "");
  truncateSync(oversizedReport, 8 * 1024 * 1024 + 1);
}

export async function inspectJUnitReport(
  page: Page,
  language: "ja" | "en",
  worktree: string,
) {
  const t = <T>(ja: T, en: T) => (language === "en" ? en : ja);
  const screenshots = process.env.GROVE_JUNIT_SCREENSHOTS;
  const previous = page.viewportSize();
  if (language === "en")
    await page.setViewportSize({ width: 390, height: 740 });
  const launch = page.getByTestId("run-tasks");
  await launch.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: t("ビルド・テスト", "Build & test"),
  });
  const reportButton = dialog.getByRole("button", {
    name: t("XML テストレポート", "XML test report"),
  });
  await page.keyboard.press("Tab");
  assert(
    await reportButton.evaluate((button) => button === document.activeElement),
  );
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  const path = dialog.getByRole("textbox", {
    name: t("XML レポートのパス", "XML report path"),
  });
  assert(await path.evaluate((input) => input === document.activeElement));

  if (language === "ja") {
    await path.fill("junit-results/external.xml");
    await path.press("Enter");
    await dialog
      .getByRole("alert")
      .getByText(/レポートを読み込めませんでした/)
      .waitFor();
    await path.fill(OVERSIZED_REPORT_PATH);
    await path.press("Enter");
    await dialog
      .getByRole("alert")
      .getByText(/8 MiB.*対象を絞って/)
      .waitFor();
  }
  await path.fill(REPORT_PATH);
  await path.press("Enter");
  await dialog.getByText(t("成功 1", "Passed 1"), { exact: true }).waitFor();
  await dialog.getByText(t("失敗 1", "Failed 1"), { exact: true }).waitFor();
  await dialog
    .getByText(t("スキップ 1", "Skipped 1"), { exact: true })
    .waitFor();
  const failures = dialog.getByRole("button", {
    name: t("失敗とエラーのみ", "Failures and errors only"),
  });
  await failures.press("Enter");
  assert.equal(await failures.getAttribute("aria-pressed"), "true");
  assert.equal(await dialog.getByText("acceptsPositiveInvoice").count(), 0);
  assert.equal(await dialog.getByText("refreshesExchangeRates").count(), 0);
  const rejected = dialog
    .locator("summary")
    .filter({ hasText: "rejectsNegativeAmount" });
  await rejected.press("Enter");
  await dialog.getByText("amount must be positive", { exact: true }).waitFor();
  const trace = dialog.getByLabel(t("スタックトレース", "Stack trace"), {
    exact: true,
  });
  await trace.waitFor();
  await page.keyboard.press("Tab");
  assert(await trace.evaluate((area) => area === document.activeElement));
  assert.equal(await trace.getByRole("link").count(), 0);
  if (language === "en") {
    await page.keyboard.press("PageDown");
    await page.waitForFunction(
      () => (document.activeElement?.scrollTop ?? 0) > 0,
    );
    await page.keyboard.press("Home");
    await page.waitForFunction(() => document.activeElement?.scrollTop === 0);
    await trace.scrollIntoViewIfNeeded();
  }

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
    await page.screenshot({ path: join(screenshots, `junit-${language}.png`) });
  }

  if (language === "ja") {
    const file = join(worktree, REPORT_PATH);
    const original = readFileSync(file);
    try {
      writeFileSync(
        file,
        '<testsuite><testcase name="latest result"/></testsuite>',
      );
      await dialog
        .getByRole("button", { name: "XML を再読み込み" })
        .press("Enter");
      await dialog.getByText("latest result", { exact: true }).waitFor();
      assert.equal(await dialog.getByText("rejectsNegativeAmount").count(), 0);
    } finally {
      writeFileSync(file, original);
    }
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(await launch.evaluate((button) => button === document.activeElement));
  if (previous) await page.setViewportSize(previous);
}
