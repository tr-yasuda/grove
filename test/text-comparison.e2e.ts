import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";

const profile = mkdtempSync(join(tmpdir(), "grove-text-comparison-"));
const service = new Service(join(profile, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const screenshots = process.env.GROVE_TEXT_COMPARISON_SCREENSHOTS;

try {
  const source = join(profile, "価格.txt");
  writeFileSync(source, "価格: 850 円\r\n在庫あり");
  const errors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const labels = (ja: string, en: string) => (locale === "ja" ? ja : en);
    const page = await browser.newPage({
      viewport:
        locale === "ja"
          ? { width: 1280, height: 800 }
          : { width: 390, height: 760 },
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
    const title = labels("テキストを比較", "Compare texts");
    await commands.fill(title);
    await page.getByRole("option", { name: new RegExp(title) }).waitFor();
    await commands.press("Enter");

    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const left = dialog.getByRole("textbox", {
      name: labels("左のテキスト", "Left text"),
      exact: true,
    });
    const right = dialog.getByRole("textbox", {
      name: labels("右のテキスト", "Right text"),
      exact: true,
    });
    await left.waitFor();
    assert(await left.evaluate((field) => field === document.activeElement));
    const initial = "価格: 900 円\n在庫あり";
    await right.fill(initial);
    await right.press("ControlOrMeta+a");
    await right.press("ControlOrMeta+c");
    await left.press("ControlOrMeta+v");
    assert.equal(await left.inputValue(), initial);
    const bounds = await right.boundingBox();
    assert(bounds);
    const session = await page.context().newCDPSession(page);
    for (const type of ["dragEnter", "dragOver", "drop"] as const)
      await session.send("Input.dispatchDragEvent", {
        type,
        x: bounds.x + 10,
        y: bounds.y + 10,
        data: { items: [], files: [source], dragOperationsMask: 1 },
      });
    await page.waitForFunction(
      (label) =>
        Array.from(document.querySelectorAll("textarea")).some(
          (field) => field.value === label,
        ),
      "価格: 850 円\n在庫あり",
    );
    assert.equal(await right.inputValue(), "価格: 850 円\n在庫あり");
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-input.png",
      });
    await dialog
      .getByRole("button", { name: labels("比較", "Compare"), exact: true })
      .click();
    await dialog.locator(".line-insert").first().waitFor();
    const panes = dialog.locator(".monaco-diff-editor");
    await panes
      .getByRole("textbox", { name: labels("右のテキスト", "Right text") })
      .waitFor({ state: "attached" });
    if (locale === "ja") {
      await panes
        .getByRole("textbox", { name: "左のテキスト" })
        .waitFor({ state: "attached" });
      await page.setViewportSize({ width: 500, height: 800 });
      await panes.locator(".modified .line-delete").first().waitFor();
      await panes
        .getByRole("textbox", { name: "右のテキスト" })
        .waitFor({ state: "attached" });
      await page.setViewportSize({ width: 1280, height: 800 });
      await panes
        .locator(".original-in-monaco-diff-editor .view-line")
        .first()
        .waitFor();
      await panes
        .getByRole("textbox", { name: "左のテキスト" })
        .waitFor({ state: "attached" });
    }
    for (const amount of ["900", "850"])
      await dialog
        .locator(".view-line")
        .filter({ hasText: amount })
        .first()
        .waitFor();
    if (screenshots)
      await page.screenshot({ path: screenshots + "-" + locale + "-diff.png" });
    await dialog
      .getByRole("button", { name: labels("左右を入れ替え", "Swap sides") })
      .click();
    await dialog
      .getByRole("button", { name: labels("入力に戻る", "Back to input") })
      .click();
    assert.equal(await right.inputValue(), initial);
    await page.keyboard.press("Escape");
    const confirm = page.getByRole("dialog", {
      name: labels("比較の入力を破棄しますか？", "Discard comparison inputs?"),
    });
    await confirm.waitFor();
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-discard.png",
      });
    await page.keyboard.press("Escape");
    await confirm.waitFor({ state: "hidden" });
    assert.equal(await right.inputValue(), initial);
    await dialog
      .getByRole("button", { name: labels("3件目を追加", "Add third text") })
      .click();
    const third = dialog.getByRole("textbox", {
      name: labels("3件目のテキスト", "Third text"),
      exact: true,
    });
    assert(await third.evaluate((field) => field === document.activeElement));
    await dialog
      .getByLabel(labels("3件目のファイルを選択", "Choose third file"))
      .setInputFiles(source);
    await page.waitForFunction(
      (field) =>
        field instanceof HTMLTextAreaElement &&
        field.value === "価格: 850 円\n在庫あり",
      await third.elementHandle(),
    );
    await left.fill("価格: 800 円\n在庫あり\n翌日発送");
    await right.fill("価格: 830 円\n在庫あり\n当日発送");
    await third.fill("価格: 850 円\n在庫あり\n当日発送");
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-three-input.png",
      });
    await dialog
      .getByRole("button", { name: labels("比較", "Compare"), exact: true })
      .click();
    for (const price of ["800", "830", "850"])
      await dialog
        .getByText("価格: " + price + " 円", { exact: true })
        .waitFor();
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-" + locale + "-three-changes.png",
      });
    await dialog
      .getByRole("button", { name: labels("次の変更", "Next change") })
      .click();
    await dialog
      .getByText(
        labels(
          "この区間では候補2件が同じです。",
          "The two candidates match in this change.",
        ),
      )
      .waitFor();
    const jump = dialog.getByRole("spinbutton", {
      name: labels("変更番号", "Change number"),
    });
    await jump.fill("1");
    await jump.press("Enter");
    assert(await jump.evaluate((input) => input === document.activeElement));
    await dialog.getByText("価格: 800 円", { exact: true }).waitFor();
    const baseline = dialog.getByRole("combobox", {
      name: labels("基準にする入力", "Compare against"),
    });
    await baseline.selectOption("2");
    await dialog.getByText("価格: 850 円", { exact: true }).waitFor();
    await dialog
      .getByRole("button", { name: labels("入力に戻る", "Back to input") })
      .click();
    assert.equal(await third.inputValue(), "価格: 850 円\n在庫あり\n当日発送");
    const compareThree = dialog.getByRole("button", {
      name: labels("比較", "Compare"),
      exact: true,
    });
    const back = dialog.getByRole("button", {
      name: labels("入力に戻る", "Back to input"),
    });
    if (locale === "ja") {
      await left.fill("\uFEFFconst\ta = 1;");
      await right.fill("const a = 1;");
      await third.fill("const\ta = 1;");
      await compareThree.click();
      await dialog.getByText("BOM", { exact: true }).waitFor();
      await dialog.getByRole("checkbox", { name: "空白を表示" }).check();
      await dialog.getByText("const·a·=·1;").waitFor();
      if (screenshots)
        await page.screenshot({ path: screenshots + "-bom.png" });
      await back.click();
    } else {
      const prefix = "a".repeat(8193);
      await left.fill(prefix + "X");
      await right.fill(prefix + "Y");
      await third.fill(prefix + "Z");
      await compareThree.click();
      await dialog
        .getByRole("button", { name: "Go to first differing character" })
        .click();
      for (const last of ["X", "Y", "Z"])
        await dialog
          .getByText("a".repeat(24) + last, { exact: true })
          .waitFor();
      if (screenshots)
        await page.screenshot({ path: screenshots + "-long.png" });
      await back.click();
    }
    await dialog
      .getByRole("button", { name: labels("比較を閉じる", "Close comparison") })
      .click();
    await confirm
      .getByRole("button", { name: labels("入力を破棄", "Discard inputs") })
      .click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(
      (button) => document.activeElement === button,
      await commandButton.elementHandle(),
    );
    assert(
      await commandButton.evaluate(
        (button) => button === document.activeElement,
      ),
    );
    assert.equal(readFileSync(source, "utf8"), "価格: 850 円\r\n在庫あり");
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(profile, { recursive: true, force: true });
}
