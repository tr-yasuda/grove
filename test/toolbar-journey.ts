import assert from "node:assert/strict";
import type { Page } from "playwright";

export async function inspectToolbar(page: Page, language: "ja" | "en") {
  const header = page.locator("main > header");
  const dependencies = header.getByRole("button", {
    name: language === "ja" ? "依存関係" : "Dependencies",
  });
  const dialog = page.getByRole("dialog", {
    name: language === "ja" ? "依存関係" : "Dependencies",
  });
  const initial = page.viewportSize();
  assert.ok(initial);
  for (const width of [430, 760, 800, 1020, 1536]) {
    await page.setViewportSize({ width, height: 720 });
    const repo = header.getByRole("button", { name: /test-project-with/ });
    const label = repo.getByText(/^test-project-with/);
    assert.ok(
      await label.evaluate((label) => {
        const text = label.firstChild;
        if (!text) return false;
        const prefix = document.createRange();
        prefix.setStart(text, 0);
        prefix.setEnd(text, "test-".length);
        return prefix.getBoundingClientRect().width < label.clientWidth;
      }),
      "復旧ボタンがあってもリポジトリ名の先頭を読める",
    );
    const overflow = await header.evaluate((bar) =>
      Array.from(bar.querySelectorAll("button")).flatMap((button) => {
        const box = button.getBoundingClientRect();
        return box.left < 0 ||
          box.right > window.innerWidth ||
          button.scrollWidth > button.clientWidth + 1
          ? [button.textContent]
          : [];
      }),
    );
    const prefix = process.env.GROVE_TOOLBAR_SCREENSHOTS;
    const sidebarTabs = page.locator("aside > .tabs");
    if (width === 430) {
      const recent = language === "ja" ? "最近開いたファイル" : "Recent files";
      const names =
        language === "ja"
          ? [
              /^変更 [0-9]+$/,
              "ファイル",
              recent,
              "Git のコミットを比較",
              "変更を再読み込み",
            ]
          : [
              /^Changes [0-9]+$/,
              "Files",
              recent,
              "Compare Git commits",
              "Refresh changes",
            ];
      for (const name of names)
        await sidebarTabs.getByRole("button", { name, exact: true }).waitFor();
      const changes = sidebarTabs.getByRole("button", { name: names[0] });
      assert.ok(
        await changes.evaluate((button) => {
          const large = button.cloneNode();
          if (!(large instanceof HTMLButtonElement) || !button.parentElement)
            return false;
          large.textContent =
            button.textContent?.replace(/[0-9]+$/, "10000") ?? "";
          button.after(large);
          const fits =
            large.scrollWidth <= large.clientWidth + 1 &&
            large.getBoundingClientRect().right <=
              button.parentElement.getBoundingClientRect().right;
          large.remove();
          return fits;
        }),
        "変更件数が5桁でもボタン内に収まる",
      );
      const trigger = sidebarTabs.getByRole("button", {
        name: recent,
        exact: true,
      });
      await trigger.click();
      const recentFiles = page.getByRole("dialog", {
        name: recent,
        exact: true,
      });
      await recentFiles.waitFor();
      await page.keyboard.press("Escape");
      await recentFiles.waitFor({ state: "hidden" });
      assert.ok(
        await trigger.evaluate((button) => button === document.activeElement),
      );
    }
    if (prefix)
      await sidebarTabs.screenshot({
        path: `${prefix}-sidebar-${language}-${width}.png`,
      });
    const clipped = await sidebarTabs.evaluate((tabs) => {
      const bounds = tabs.getBoundingClientRect();
      return Array.from(tabs.querySelectorAll("button")).flatMap((button) => {
        const box = button.getBoundingClientRect();
        return box.left < bounds.left ||
          box.right > bounds.right ||
          box.top < bounds.top ||
          box.bottom > bounds.bottom ||
          button.scrollWidth > button.clientWidth + 1
          ? [button.title || button.textContent]
          : [];
      });
    });
    assert.deepEqual(
      clipped,
      [],
      `${language}・幅${width}px でファイル操作が隠れない`,
    );
    if (width === 430) {
      await dependencies.focus();
      await page.keyboard.press("Shift+Tab");
      if (language === "en") {
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Enter");
        await page.getByRole("button", { name: "Recover worktree" }).waitFor();
        await page.keyboard.press("Escape");
      }
      await page.keyboard.press("Shift+Tab");
      const path = repo.getByText(/\/test-project-with/);
      await path.waitFor();
      await page.keyboard.press("Escape");
      await path.waitFor({ state: "hidden" });
      assert.ok(await repo.evaluate((button) => button.matches(":focus")));
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await path.waitFor();
      if (prefix)
        await page.screenshot({ path: `${prefix}-${language}-focus.png` });
      const box = await dependencies.boundingBox();
      assert.ok(box);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
    if (prefix)
      await header.screenshot({ path: `${prefix}-${language}-${width}.png` });
    assert.deepEqual(overflow, [], `${language}・幅${width}px のツールバー`);
  }
  const search = header.getByRole("button", {
    name: language === "ja" ? /すべてを検索/ : /Search everywhere/,
  });
  await search.focus();
  await page.setViewportSize({ width: 430, height: 720 });
  assert.ok(await search.evaluate((button) => button.matches(":focus")));
  await page.keyboard.press("Enter");
  await page.getByTestId("search").waitFor();
  await page.keyboard.press("Escape");
  await page.getByTestId("search").waitFor({ state: "hidden" });
  assert.ok(await search.evaluate((button) => button.matches(":focus")));
  await page.keyboard.press("Tab");
  assert.ok(await dependencies.evaluate((button) => button.matches(":focus")));
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await dependencies.evaluate((button) => button.matches(":focus")));
  await page.setViewportSize(initial);
}
