import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Locator } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const path = "costs.sql";
const source = `
  CREATE TABLE costs (day, amount);
  INSERT INTO costs VALUES (1, -1), (2, 0), (3, NULL), (4, 100), (4, 100),
                           (5, '10'), (6, x'ffff'), (7, 1e999);
  SELECT day AS cost, amount AS cost FROM costs ORDER BY rowid;
  SELECT 9007199254740992 AS integer_value, -1e308 AS real_value
  UNION ALL SELECT 9007199254740993, 0.5
  UNION ALL SELECT 9007199254740994, 1e308;
  VALUES (-100000), (-1), (0), (1), (100000);
`;
const screenshots = process.env.GROVE_QUERY_CHART_SCREENSHOTS;

function barBounds(mark: Locator) {
  return mark.evaluate((button) => {
    const shape = button.parentElement?.querySelector("[data-chart-bar]");
    if (!shape) throw Error("棒の描画要素がありません。");
    const { top, bottom, height } = shape.getBoundingClientRect();
    return { top, bottom, height };
  });
}

test("SQL の実行結果をグラフで調べて、重複する点から元の結果行に戻る", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "grove-query-charts-"));
  process.env.ADE_WORKTREES = join(temporary, "trees");
  const repository = join(temporary, "repo");
  const service = new Service(join(temporary, "profile.sqlite"), () => {});
  try {
    await mkdir(repository);
    await writeFile(join(repository, path), source);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-qb", "main");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "初期状態");
    const session = await service.api.create(
      repository,
      "費用の照会結果を調べる",
    );
    const browser = await launchChromium();
    try {
      for (const [locale, width] of [
        ["ja", 1280],
        ["en", 690],
      ] as const) {
        const tr = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const page = await browser.newPage({
          viewport: { width, height: 1024 },
        });
        page.setDefaultTimeout(8_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.exposeFunction(
          "invoke",
          (operation: string, ...args: unknown[]) => {
            assert(Object.hasOwn(service.api, operation), operation);
            const method: unknown = Reflect.get(service.api, operation);
            assert(typeof method === "function", operation);
            return Reflect.apply(method, service.api, args);
          },
        );
        await page.addInitScript(
          ({ sessionId, path, locale }) => {
            if (window !== window.top) return;
            localStorage.setItem("grove.locale", locale);
            localStorage.setItem("current", JSON.stringify(sessionId));
            localStorage.setItem("selected", JSON.stringify(path));
            localStorage.setItem("editing", "true");
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { sessionId: session.id, path, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);

        const run = page.getByRole("button", {
          name: tr("一時DBで実行", "Run in memory"),
          exact: true,
        });
        await run.press("Enter");
        const preview = page.locator(".document-preview");
        const first = preview.getByRole("region", {
          name: tr("結果 1", "Result 1"),
          exact: true,
        });
        const second = preview.getByRole("region", {
          name: tr("結果 2", "Result 2"),
          exact: true,
        });
        const chartToggle = tr("グラフを表示", "Show chart");
        const open = first.getByRole("button", { name: chartToggle });
        await open.press("Enter");
        const kind = first.getByRole("combobox", {
          name: tr("種類", "Chart type"),
        });
        const x = first.getByRole("combobox", { name: tr("X軸", "X axis") });
        const y = first.getByRole("combobox", { name: tr("Y軸", "Y axis") });
        const label = (index: number) => tr(`${index} 行目`, `Row ${index}`);
        assert.equal(await kind.inputValue(), "bar");
        assert.equal(await x.inputValue(), "");
        assert.equal(await y.getByRole("option", { name: /cost/ }).count(), 2);
        await y.selectOption({ label: "2. cost" });
        for (const control of [kind, x, y]) {
          assert(
            await control.evaluate((element) => {
              const label = element.closest("label");
              return label && element.clientWidth + 2 >= label.clientWidth;
            }),
          );
        }
        await first
          .getByText(tr("4 / 8 行を表示", "Plotting 4 of 8 rows"))
          .waitFor();
        const graph = first.getByRole("group", {
          name: tr("結果グラフ", "Result chart"),
        });
        const negative = graph.getByRole("button", {
          name: `${label(1)} · X 1 · Y -1`,
        });
        const zero = graph.getByRole("button", {
          name: `${label(2)} · X 2 · Y 0`,
        });
        const positive = graph.getByRole("button", {
          name: `${label(4)} · X 4 · Y 100`,
        });
        const baseline = await graph
          .locator("[data-chart-baseline]")
          .evaluate((line) => {
            const { height, bottom } = line.getBoundingClientRect();
            return { height, bottom };
          });
        assert.equal(baseline.height, 1);
        const base = baseline.bottom;
        assert(Math.abs((await barBounds(positive)).bottom - base) <= 0.5);
        const negativeBar = await barBounds(negative);
        assert(negativeBar.top >= base - 0.5, "負の棒が基準線から下に伸びる");
        assert(negativeBar.bottom > base, "小さい負の値にも高さがある");
        const zeroMark = await barBounds(zero);
        assert(
          zeroMark.top <= base && zeroMark.bottom >= base,
          "0の目印が基準線を指す",
        );
        assert(zeroMark.height <= 2, "0を正の棒として描かない");
        const go = first.getByRole("button", {
          name: tr("結果行へ移動", "Go to result row"),
        });
        await negative.click();
        assert.equal(await negative.getAttribute("aria-pressed"), "true");
        if (screenshots) {
          await go.scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${screenshots}-${locale}-bar.png` });
        }
        await go.click();
        const negativeRow = first.getByRole("row", {
          name: label(1),
          exact: true,
        });
        assert.deepEqual(
          await negativeRow.getByRole("cell").allTextContents(),
          ["1", "-1"],
        );
        assert(
          await negativeRow.evaluate(
            (element) => element === document.activeElement,
          ),
        );

        await kind.selectOption("line");
        await x.selectOption({ label: "1. cost" });
        // NULL の行を挟むため、1–2行目と4–5行目は別の線になる。
        const segments = graph.locator("polyline");
        assert.equal(await segments.count(), 2);
        if (screenshots) {
          await kind.scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${screenshots}-${locale}-line.png` });
        }
        await kind.selectOption("scatter");
        assert.equal(await segments.count(), 0);
        const plottedRow = first.getByRole("combobox", {
          name: tr("グラフ上の行", "Plotted row"),
        });
        assert.deepEqual(
          await plottedRow.getByRole("option").allTextContents(),
          [
            tr("行を選択", "Choose a row"),
            `${label(1)} · X 1 · Y -1`,
            `${label(2)} · X 2 · Y 0`,
            `${label(4)} · X 4 · Y 100`,
            `${label(5)} · X 4 · Y 100`,
          ],
        );
        await plottedRow.press("End");
        assert.equal(await plottedRow.inputValue(), "4");
        if (screenshots) {
          await go.scrollIntoViewIfNeeded();
          await page.screenshot({
            path: `${screenshots}-${locale}-scatter.png`,
          });
        }
        await page.keyboard.press("Tab");
        assert(
          await go.evaluate((element) => element === document.activeElement),
        );
        await page.keyboard.press("Enter");
        const duplicate = first.getByRole("row", {
          name: label(5),
          exact: true,
        });
        assert(
          await duplicate.evaluate(
            (element) => element === document.activeElement,
          ),
        );
        assert.deepEqual(await duplicate.getByRole("cell").allTextContents(), [
          "4",
          "100",
        ]);
        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}-row.png` });

        await second.getByRole("button", { name: chartToggle }).click();
        await second
          .getByRole("combobox", { name: tr("種類", "Chart type") })
          .selectOption("scatter");
        await second
          .getByRole("combobox", { name: tr("X軸", "X axis") })
          .selectOption("0");
        await second
          .getByRole("combobox", { name: tr("Y軸", "Y axis") })
          .selectOption("1");
        await second
          .getByRole("button", {
            name: `${label(2)} · X 9007199254740993 · Y 0.5`,
          })
          .click();
        await second
          .getByRole("button", { name: tr("結果行へ移動", "Go to result row") })
          .click();
        const integer = second.getByRole("row", {
          name: label(2),
          exact: true,
        });
        assert(
          await integer.evaluate(
            (element) => element === document.activeElement,
          ),
        );
        assert(
          await integer
            .getByRole("cell")
            .first()
            .evaluate((cell) => {
              const range = document.createRange();
              range.selectNodeContents(cell);
              return range.getClientRects().length === 1;
            }),
          "長い整数の途中で改行しない",
        );
        assert.deepEqual(await integer.getByRole("cell").allTextContents(), [
          "9007199254740993",
          "0.5",
        ]);
        assert.equal(
          await first
            .getByRole("combobox", { name: tr("種類", "Chart type") })
            .inputValue(),
          "scatter",
        );

        const extremes = preview.getByRole("region", {
          name: tr("結果 3", "Result 3"),
        });
        await extremes.getByRole("button", { name: chartToggle }).click();
        const origin = await extremes
          .locator("[data-chart-baseline]")
          .evaluate((node) => node.getBoundingClientRect().bottom);
        const tinyLoss = await barBounds(
          extremes.getByRole("button", { name: label(2) + " · X 2 · Y -1" }),
        );
        const tinyGain = await barBounds(
          extremes.getByRole("button", { name: label(4) + " · X 4 · Y 1" }),
        );
        assert(
          tinyLoss.height >= 1 && Math.abs(tinyLoss.top - origin) < 0.5,
          "微小な負の棒は基準線の下に見える",
        );
        assert(
          tinyGain.height >= 1 && Math.abs(tinyGain.bottom - origin) < 0.5,
          "微小な正の棒は基準線の上に見える",
        );
        if (screenshots)
          await page.screenshot({
            path: screenshots + "-" + locale + "-extremes.png",
          });

        await page
          .getByRole("button", { name: tr("閉じる", "Close"), exact: true })
          .click();
        await preview.waitFor({ state: "hidden" });
        await page
          .locator(".gc-host .monaco-editor .view-line")
          .first()
          .click();
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText("SELECT amount FROM costs;");
        await run.click();
        await preview.getByText(/no such table: costs/).waitFor();
        assert.equal(await preview.getByRole("table").count(), 0);
        assert.equal(
          await preview.getByRole("button", { name: chartToggle }).count(),
          0,
        );
        assert.deepEqual(errors, []);
        assert.equal(await readFile(join(session.cwd, path), "utf8"), source);
        await page.close();
      }
    } catch (error) {
      const page = browser.contexts().at(-1)?.pages().at(-1);
      if (screenshots && page)
        await page
          .screenshot({ path: `${screenshots}-failure.png` })
          .catch(() => {});
      throw error;
    } finally {
      await browser.close();
    }
  } finally {
    await service.shutdown();
    service.store.db.close();
    await rm(temporary, { recursive: true, force: true });
  }
});
