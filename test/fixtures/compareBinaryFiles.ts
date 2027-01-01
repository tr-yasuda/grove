import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
export async function compareBinaryFiles(
  page: Page,
  profile: string,
  locale: "ja" | "en",
  native: boolean,
) {
  const screenshots = process.env.GROVE_BINARY_COMPARISON_SCREENSHOTS;
  const before = join(profile, "before.bin");
  const source = join(profile, "after.bin");
  const original = Buffer.alloc(514, 0);
  const updated = Buffer.alloc(515, 0);
  updated[2] = 255;
  updated[513] = 127;
  writeFileSync(before, original);
  writeFileSync(source, updated);
  const labels = (ja: string, en: string) => (locale === "ja" ? ja : en);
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
  const title = labels("バイナリファイルを比較", "Compare binary files");
  await commands.fill(title);
  await page.getByRole("option", { name: new RegExp(title) }).waitFor();
  await commands.press("Enter");

  const dialog = page.getByRole("dialog", { name: title, exact: true });
  const left = dialog.getByLabel(labels("左のファイル", "Left file"));
  const right = dialog.getByLabel(labels("右のファイル", "Right file"));
  await left.waitFor();
  assert(await left.evaluate((field) => field === document.activeElement));
  await left.setInputFiles(before);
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
  await dialog
    .getByText(labels("3 バイトが異なります。", "3 byte offsets differ."))
    .waitFor();
  await dialog.getByText(/0x0–0x7F/).waitFor();
  for (const [control, file] of [
    [left, "before.bin"],
    [right, "after.bin"],
  ] as const) {
    assert(
      await control.evaluate(
        (input, name) =>
          document
            .getElementById(input.getAttribute("aria-describedby") ?? "")
            ?.textContent?.includes(name),
        file,
      ),
    );
  }
  if (locale === "en") {
    const table = dialog.getByRole("region", { name: "Byte comparison table" });
    const offset = dialog.getByRole("textbox", { name: "Offset" });
    const initialSize = page.viewportSize();
    assert(initialSize);
    await page.setViewportSize({ width: 390, height: 360 });
    assert(
      await table.evaluate((node) => node.clientHeight >= 80),
      "No room to read bytes",
    );
    await offset.fill("0x2");
    await table.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await offset.press("Enter");
    await page.waitForFunction(() => {
      const row = document.querySelector("tr[aria-current=location]");
      const area = row?.closest("section");
      if (!row || !area) return false;
      const target = row.getBoundingClientRect();
      const visible = area.getBoundingClientRect();
      if (
        !row.contains(
          document.elementFromPoint(target.left + 10, target.top + 10),
        )
      )
        return false;
      return (
        target.top >=
          (area.querySelector("thead")?.getBoundingClientRect().bottom ??
            visible.top) -
            1 && target.bottom <= Math.min(innerHeight, visible.bottom + 1)
      );
    });
    if (screenshots) {
      await page.screenshot({ path: screenshots + "-short.png" });
    }
    await page.setViewportSize(initialSize);
  }
  if (screenshots)
    await page.screenshot({
      path: screenshots + "-" + locale + "-first.png",
    });
  await dialog
    .getByRole("button", {
      name: labels("次の差分ページ", "Next changed page"),
    })
    .click();
  await dialog.getByText(/0x200–0x202/).waitFor();
  assert(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
  if (screenshots)
    await page.screenshot({ path: screenshots + "-" + locale + "-last.png" });
  await dialog
    .getByRole("button", { name: labels("左右を入れ替え", "Swap sides") })
    .click();
  await dialog.getByText(/0x200–0x202/).waitFor();
  await left.setInputFiles(before);
  await dialog
    .getByText(
      labels(
        "ファイルの内容は同じです。",
        "The files have identical contents.",
      ),
    )
    .waitFor();
  if (native && process.platform === "linux") {
    await left.setInputFiles("/proc/uptime");
    await dialog.getByRole("alert").waitFor();
    assert.equal(await dialog.locator("table").count(), 0);
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(
    (button) => document.activeElement === button,
    await commandButton.elementHandle(),
  );
  assert(
    await commandButton.evaluate((button) => button === document.activeElement),
  );
  assert.deepEqual(readFileSync(before), original);
  assert.deepEqual(readFileSync(source), updated);
}
