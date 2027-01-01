import assert from "node:assert/strict";
import { folderComparison } from "../src/platform/folderComparison.ts";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";

const profile = mkdtempSync(join(tmpdir(), "grove-folder-comparison-"));
const service = new Service(join(profile, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const screenshots = process.env.GROVE_FOLDER_COMPARISON_SCREENSHOTS;

try {
  const left = join(profile, "left");
  const right = join(profile, "right");
  mkdirSync(left);
  mkdirSync(right);
  const folders = folderComparison(async (side) =>
    side === "left" ? left : right,
  );
  const api = { ...service.api, ...folders.api };
  const source = join(left, "価格.txt");
  writeFileSync(join(right, "価格.txt"), "価格: 900 円\r\n在庫あり");
  writeFileSync(join(left, "独自.txt"), "左だけ");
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
          Object.hasOwn(api, method) && Reflect.get(api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, api, args);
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
    const title = labels("フォルダーを比較", "Compare folders");
    await commands.fill(title);
    await page.getByRole("option", { name: new RegExp(title) }).waitFor();
    await commands.press("Enter");

    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await dialog
      .getByRole("button", {
        name: labels("フォルダーを選択して比較", "Choose folders and compare"),
      })
      .click();
    const list = dialog.getByRole("listbox", {
      name: labels("比較結果", "Comparison results"),
    });
    const price = list.getByRole("option", { name: /価格.txt/u });
    const only = list.getByRole("option", { name: /独自.txt/u });
    await price.waitFor();
    assert((await only.innerText()).includes(labels("左のみ", "Left only")));
    if (screenshots)
      await page.screenshot({ path: screenshots + "-" + locale + "-list.png" });
    await dialog
      .getByRole("button", { name: labels("左右を入れ替え", "Swap sides") })
      .click();
    assert((await only.innerText()).includes(labels("右のみ", "Right only")));
    const filter = dialog.getByLabel(
      labels("相対パスで絞り込む", "Filter relative paths"),
    );
    await filter.fill("価格");
    await only.waitFor({ state: "hidden" });
    await list.focus();
    await list.press("Enter");
    await dialog
      .locator(".view-line")
      .filter({ hasText: "850" })
      .first()
      .waitFor();
    await dialog
      .locator(".view-line")
      .filter({ hasText: "900" })
      .first()
      .waitFor();
    await dialog.locator(".line-insert, .line-delete").first().waitFor();
    assert(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    );
    if (screenshots)
      await page.screenshot({ path: screenshots + "-" + locale + "-diff.png" });
    if (locale === "en") {
      await dialog
        .getByRole("button", { name: "Back to comparison results" })
        .click();
      assert(
        await list.evaluate((element) => element === document.activeElement),
      );
    }
    await filter.fill("");
    await dialog
      .getByLabel(labels("比較基準", "Compare by"))
      .selectOption("size");
    await price.waitFor({ state: "hidden" });
    await only.waitFor();
    await dialog
      .getByRole("button", { name: labels("比較を閉じる", "Close comparison") })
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
