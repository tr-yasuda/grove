import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { Locator } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  readFixtureSamples,
  recordJfrComparison,
} from "./fixtures/jfrComparisonRecording.ts";

const jdk = spawnSync("java", ["--list-modules"], {
  encoding: "utf8",
  timeout: 3_000,
});
const jfrAvailable =
  process.platform !== "win32" &&
  Number(/^jdk\.compiler@(\d+)/m.exec(jdk.stdout ?? "")?.[1]) >= 17 &&
  /^jdk\.jfr@/m.test(jdk.stdout) &&
  spawnSync("jfr", ["version"], { timeout: 3_000 }).status === 0;

function numericValue(text: string) {
  return Number.parseFloat(text.replace("−", "-").replaceAll(",", ""));
}

async function expectShares(
  row: Locator,
  baseline: { count: number; total: number },
  comparison: { count: number; total: number },
  unobserved?: string,
) {
  const cells = await row.getByRole("cell").allInnerTexts();
  assert.equal(cells.length, 3);
  const shares = [
    baseline.count / baseline.total,
    comparison.count / comparison.total,
  ];
  for (const [index, sample] of [baseline, comparison].entries()) {
    if (unobserved && index === 0) {
      assert.equal(cells[index], unobserved);
    } else {
      const [count, percent] = cells[index].split("\n");
      assert.equal(numericValue(count), sample.count);
      assert(
        Math.abs(numericValue(percent) - shares[index] * 100) < 0.0051,
        percent,
      );
    }
  }
  const difference = (shares[1] - shares[0]) * 100;
  assert(Math.abs(numericValue(cells[2]) - difference) < 0.0051, cells[2]);
}

test(
  "Chromium の日英表示で実 JDK の2記録を照合し、30件を超えるメソッドとオーバーロードを検索する",
  { skip: jfrAvailable ? false : "JDK 17 以降の Flight Recorder が必要です。" },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "grove-jfr-compare-browser-"));
    const repository = join(root, "repo");
    const filename = "cpu.jfr";
    const baseline = join(repository, filename);
    const comparison = join(root, filename);
    process.env.ADE_WORKTREES = join(root, "trees");
    const service = new Service(
      join(root, "profile.sqlite"),
      () => {},
      async () => comparison,
    );
    const screenshots = process.env.GROVE_JFR_SCREENSHOTS;
    try {
      mkdirSync(repository);
      recordJfrComparison(root, baseline, comparison);
      const oldSamples = readFixtureSamples(baseline);
      const newSamples = readFixtureSamples(comparison);
      const overload = "ComparisonFixture.variant(J)V";
      const beforeOverload = "ComparisonFixture.variant()V";
      const hotspot = "ComparisonFixture.hotspot(J)V";
      const oldHotspot = oldSamples.filter(
        ([method]) => method === hotspot,
      ).length;
      const newHotspot = newSamples.filter(
        ([method]) => method === hotspot,
      ).length;
      const newOverload = newSamples.filter((stack) =>
        stack.includes(overload),
      ).length;
      assert(oldHotspot > 10 && newHotspot > 10 && newOverload > 10);
      assert(!oldSamples.some((stack) => stack.includes(overload)));
      assert(oldSamples.some((stack) => stack.includes(beforeOverload)));
      assert(!newSamples.some((stack) => stack.includes(beforeOverload)));
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository });
      git("init", "-q");
      git("add", filename);
      git(...testGitIdentity, "commit", "-qm", "Baseline JFR");
      const session = await service.api.create(repository, "JFR の比較");
      const browser = await launchChromium();
      try {
        for (const locale of ["ja", "en"] as const) {
          const en = locale === "en";
          const page = await browser.newPage({
            viewport: { width: en ? 760 : 1440, height: en ? 740 : 900 },
          });
          page.setDefaultTimeout(15_000);
          const pageErrors: string[] = [];
          page.on("pageerror", (error) => pageErrors.push(error.message));
          await page.exposeFunction(
            "backend",
            (method: string, ...args: unknown[]) =>
              dispatchDesktopRequest(
                {
                  ...service.api,
                  choose: async () => undefined,
                  pluginCatalog: async () => "",
                  flushDraftStorage: () => {},
                  reloadRenderer: async () => {},
                  setDialogLanguage: () => {},
                  terminal: async () => {},
                  input: () => {},
                  terminalDrained: () => {},
                },
                method,
                args,
              ),
          );
          await page.addInitScript(
            ({ id, locale }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("editing", "true");
              localStorage.setItem("grove.locale", locale);
              window.grove = {
                invoke: (method, ...args) =>
                  Reflect.apply(Reflect.get(window, "backend"), window, [
                    method,
                    ...args,
                  ]),
                on: () => () => {},
              };
            },
            { id: session.id, locale },
          );
          await page.goto(
            pathToFileURL(join(import.meta.dirname, "../dist/index.html")).href,
          );
          await page.getByTitle(filename, { exact: true }).click();
          const inspector = page.getByRole("region", {
            name: en ? "JFR profile" : "JFR プロファイル",
          });
          await inspector
            .getByRole("button", {
              name: en ? "Analyze" : "分析する",
              exact: true,
            })
            .press("Enter");

          const choose = inspector.getByRole("button", {
            name: en ? "Choose recording to compare" : "比較する記録を選ぶ",
          });
          await choose.press("Enter");
          const result = inspector.getByRole("region", {
            name: en ? "Execution sample comparison" : "実行サンプルの比較",
          });
          const oldRecord = result.getByRole("region", {
            name: en ? "Baseline recording" : "基準記録",
          });
          const newRecord = result.getByRole("region", {
            name: en ? "Comparison recording" : "比較記録",
          });
          for (const [section, samples] of [
            [oldRecord, oldSamples],
            [newRecord, newSamples],
          ] as const) {
            await section.getByText(filename, { exact: true }).waitFor();
            assert.equal(
              numericValue(await section.locator("dd").first().innerText()),
              samples.length,
            );
          }

          const query = result.getByRole("searchbox");
          await query.fill("ComparisonFixture.call");
          assert.equal(await result.locator("tbody tr").count(), 30);
          await result
            .getByRole("button", { name: en ? "Next page" : "次のページ" })
            .press("Enter");
          assert.equal(await result.locator("tbody tr").count(), 6);
          await query.fill(hotspot);
          await expectShares(
            result.locator("tbody tr"),
            { count: oldHotspot, total: oldSamples.length },
            { count: newHotspot, total: newSamples.length },
          );
          await result
            .getByRole("button", { name: en ? "In stack" : "経路内" })
            .press("Enter");
          await query.fill(overload);
          await expectShares(
            result.locator("tbody tr"),
            { count: 0, total: oldSamples.length },
            { count: newOverload, total: newSamples.length },
            en ? "Not observed" : "未観測",
          );
          assert.equal(
            await result.evaluate(
              (element) => element.scrollWidth <= element.clientWidth,
            ),
            true,
          );
          if (screenshots)
            await page.screenshot({
              path: `${screenshots}-comparison-${locale}.png`,
            });

          await result
            .getByRole("button", {
              name: en ? "Back to baseline analysis" : "基準の分析に戻る",
            })
            .press("Enter");
          await result.waitFor({ state: "hidden" });
          assert.equal(
            await choose.evaluate(
              (button) => button === document.activeElement,
            ),
            true,
          );
          assert.deepEqual(pageErrors, []);
          await page.close();
        }
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
