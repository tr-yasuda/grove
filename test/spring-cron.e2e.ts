import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";

const profile = mkdtempSync(join(tmpdir(), "grove-spring-cron-"));
const service = new Service(join(profile, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const screenshots = process.env.GROVE_SPRING_CRON_SCREENSHOTS;

try {
  const errors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const labels = (ja: string, en: string) => (locale === "ja" ? ja : en);
    const page = await browser.newPage({
      viewport:
        locale === "ja"
          ? { width: 1280, height: 800 }
          : { width: 450, height: 760 },
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        const operation: unknown =
          Object.hasOwn(service.api, method) &&
          Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript((language) => {
      localStorage.setItem("grove.locale", language);
      window.grove = { invoke: window.invoke, on: () => () => {} };
    }, locale);
    await page.goto(new URL("../dist/index.html", import.meta.url).href);

    const startup = page.getByRole("dialog", {
      name: labels("新規セッション", "New session"),
      exact: true,
    });
    await startup.waitFor();
    await page.keyboard.press("Escape");
    await startup.waitFor({ state: "hidden" });

    const commandPalette = labels("コマンドパレット", "Command palette");
    const commandButton = page.getByRole("button", {
      name: commandPalette,
      exact: true,
    });
    await commandButton.click();
    const commands = page.getByRole("combobox", { name: commandPalette });
    const title = labels("Spring cron の実行予定", "Spring cron preview");
    await commands.fill(title);
    await page.getByRole("option", { name: new RegExp(title) }).waitFor();
    await commands.press("Enter");

    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const dialect = dialog.getByLabel(labels("cron の方言", "Cron dialect"));
    assert(
      await dialect.evaluate((select) => select === document.activeElement),
    );
    const submit = dialog.getByRole("button", {
      name: labels("次の一致を調べる", "Find next match"),
    });
    await submit.click();
    await dialog
      .getByText(
        labels("cron の方言を選んでください。", "Choose the cron dialect."),
        { exact: true },
      )
      .waitFor();
    await dialect.selectOption({
      label: labels("Spring（6 欄）", "Spring (6 fields)"),
    });

    const zone = dialog.getByLabel(labels("タイムゾーン", "Time zone"), {
      exact: true,
    });
    const reference = dialog.getByLabel(
      labels("基準時刻", "Reference instant"),
      { exact: true },
    );
    const expression = dialog.getByLabel(labels("cron 式", "Cron expression"), {
      exact: true,
    });
    await expression.fill("0 0 0 13 * FRI");
    await reference.fill("2026-12-01T00:00:00Z");
    await submit.click();
    await dialog
      .getByText(
        labels(
          "タイムゾーンに UTC または Asia/Tokyo などを入力してください。",
          "Enter UTC or a time zone such as Asia/Tokyo.",
        ),
        { exact: true },
      )
      .waitFor();
    await zone.fill("UTC");
    await zone.press("Enter");
    const friday = dialog.getByText("2027-08-13 00:00:00 UTC+00:00", {
      exact: true,
    });
    await friday.waitFor();
    await dialog.getByText("2027-08-13T00:00:00Z", { exact: true }).waitFor();
    await zone.fill("Asia/Kolkata");
    await friday.waitFor({ state: "hidden" });
    await expression.fill("@daily");
    await submit.click();
    await dialog.getByText("2026-12-01T18:30:00Z", { exact: true }).waitFor();
    await zone.fill("America/New_York");

    const compare = dialog.getByRole("checkbox", {
      name: labels("変更前後を比較", "Compare before and after"),
    });
    await compare.check();
    assert(
      await compare.evaluate((checkbox) => {
        const label = checkbox.closest("label");
        const box = checkbox.getBoundingClientRect();
        return (
          !!label &&
          box.width <= 18 &&
          box.left <= label.getBoundingClientRect().left + 4
        );
      }),
    );

    const before = dialog.getByLabel(
      labels("変更前の cron 式", "Before cron expression"),
      { exact: true },
    );
    const after = dialog.getByLabel(
      labels("変更後の cron 式", "After cron expression"),
      { exact: true },
    );
    await before.fill("-");
    await after.fill("0 30 1 * * *");
    await reference.fill("2026-11-01T05:29:59Z");
    await submit.click();
    const beforeResult = dialog.getByRole("region", {
      name: labels("変更前", "Before"),
    });
    const afterResult = dialog.getByRole("region", {
      name: labels("変更後", "After"),
    });
    await beforeResult
      .getByText(
        labels(
          "このスケジュールは無効です（-）。",
          "This schedule is disabled (-).",
        ),
        { exact: true },
      )
      .waitFor();
    await afterResult
      .getByText("2026-11-01 01:30:00 UTC-04:00", { exact: true })
      .waitFor();
    await afterResult
      .getByText("2026-11-01 01:30:00 UTC-05:00", { exact: true })
      .waitFor();
    await afterResult
      .getByText("2026-11-01T06:30:00Z", { exact: true })
      .waitFor();
    assert.equal(await afterResult.getByRole("listitem").count(), 3);
    await dialog
      .getByText(
        labels(
          "指定条件から計算した一致時刻です。実行環境での実行は確認していません。",
          "Matching times are calculated from the entered values. Runtime execution is unverified.",
        ),
        { exact: true },
      )
      .waitFor();
    assert(
      await dialog
        .locator("section.palette")
        .evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1),
    );
    if (screenshots)
      await dialog
        .locator("section.palette")
        .screenshot({ path: `${screenshots}-${locale}.png` });

    await before.fill("${jobs.example}");
    await afterResult.waitFor({ state: "hidden" });
    await submit.click();
    await beforeResult
      .getByText(
        labels(
          "実行時に解決される式です。解決後の値を入力してください。",
          "This expression is resolved at runtime. Enter the resolved value.",
        ),
        { exact: true },
      )
      .waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(
      await commandButton.evaluate(
        (button) => button === document.activeElement,
      ),
    );
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(profile, { recursive: true, force: true });
}
