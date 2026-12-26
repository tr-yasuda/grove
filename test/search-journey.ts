import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page } from "playwright";
import type { Service } from "../src/service.ts";
import { logger } from "../src/platform/logger.ts";

// Two clients use the same project and task names. Select by visible context,
// never by an internal session id, before making an edit.
export async function chooseProject(
  page: Page,
  service: Service,
  repo: string,
) {
  const sessionName = "請求照合";
  const filename = "売上 [Q4] $price.ts";
  async function forClient(client: string) {
    const project = join(dirname(repo), client, "ledger");
    mkdirSync(dirname(project));
    execFileSync("git", ["clone", "--quiet", "--local", repo, project]);
    const session = await service.api.create(project, sessionName);
    writeFileSync(join(session.cwd, filename), "// " + client + "\n");
    return session.cwd;
  }
  const east = await forClient("east");
  const west = await forClient("west");
  await page.reload();
  const prompt = page.getByTestId("prompt");
  await prompt.fill("確認中");
  const search = page.getByTestId("search");
  const openSearch = async () => {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await search.waitFor();
  };
  await page.keyboard.press("Shift+A");
  await page.keyboard.press("Shift");
  assert.equal(await search.count(), 0);
  await page.keyboard.press("ArrowLeft");
  await openSearch();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
  await page.keyboard.insertText("です");
  assert.equal(await prompt.inputValue(), "確認中ですA");
  await prompt.fill("");
  await openSearch();
  await search.fill(sessionName);
  const ready = page.locator("[role=listbox][aria-busy=false]");
  const options = ready.getByRole("option");
  for (const location of ["east/ledger", "west/ledger"])
    await options
      .getByText(location, { exact: true })
      .waitFor({ state: "visible" });
  assert.equal(await options.count(), 2);
  if (
    !(await options
      .first()
      .getByText("east/ledger", { exact: true })
      .isVisible())
  )
    await search.press("ArrowDown");
  await ready
    .getByRole("option", { selected: true })
    .getByText("east/ledger", { exact: true })
    .waitFor();
  await search.press("Enter");
  await page.locator("footer").filter({ hasText: east }).waitFor();
  await openSearch();
  await search.fill("main.ts");
  await search.fill("売上Q4");
  await ready
    .getByRole("option", { selected: true })
    .filter({ hasText: filename })
    .waitFor();
  await search.press("Enter");
  const line = page.locator(".gc-host .view-line").first();
  await line.filter({ hasText: "east" }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" OK");
  await page.locator(".gc-bar").filter({ hasText: "未保存" }).waitFor();
  await openSearch();
  await search.fill(sessionName);
  await search.press("Escape");
  await search.waitFor({ state: "hidden" });
  await page.keyboard.insertText("!");
  await line.filter({ hasText: "OK!" }).waitFor();
  await page.keyboard.press("Control+s");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.equal(readFileSync(join(east, filename), "utf8"), "// east OK!\n");
  assert.equal(readFileSync(join(west, filename), "utf8"), "// west\n");
  // Move away from the line end and immediately reopen the workbench.
  await page.keyboard.press("ArrowLeft");
  const paneDivider = page.locator(".grip").first();
  const width = await paneDivider.getAttribute("aria-valuenow");
  assert.ok(width);
  await page.reload();
  await line.filter({ hasText: "OK!" }).waitFor();
  assert.equal(await paneDivider.getAttribute("aria-valuenow"), width);
  await prompt.focus();
  await page.keyboard.press("F6");
  await page.locator(".gc-host :focus").first().waitFor({ state: "attached" });
  await page.keyboard.insertText("再開");
  await line.filter({ hasText: "OK再開!" }).waitFor();
  await page.keyboard.press("Control+s");
  await page.locator(".gc-bar").filter({ hasText: "保存済み" }).waitFor();
  assert.equal(readFileSync(join(east, filename), "utf8"), "// east OK再開!\n");
  assert.equal(readFileSync(join(west, filename), "utf8"), "// west\n");
  await findInWorktree(page, east, west);
  logger.info(
    "OK: 再起動後にペイン幅と編集位置を復元し、F6で元の位置から編集を再開できる",
  );
  logger.info(
    "OK: キーボードフォーカスの復帰、同名セッションの選択、日本語や記号を含むパスの編集",
  );
}

async function findInWorktree(page: Page, east: string, west: string) {
  const screenshotDir = process.env.GROVE_SEARCH_SCREENSHOTS;
  const snapshot = async (name: string) => {
    if (screenshotDir)
      await page.screenshot({
        path: join(screenshotDir, `search-${name}.png`),
      });
  };
  const textPath = "売上 [Q4] $notes.txt";
  const text = "前の行\n".repeat(42) + "東の請求 明細.[4]\n";
  writeFileSync(join(east, textPath), text);
  writeFileSync(join(west, textPath), "西の請求 明細.[4]\n");
  async function openSearch() {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page.getByRole("button", { name: "作業ツリー内を検索" }).click();
    await page.getByRole("combobox", { name: "本文を検索" }).waitFor();
  }
  const dialog = page.getByRole("dialog", { name: "作業ツリー内を検索" });
  const search = dialog.getByRole("combobox", { name: "本文を検索" });
  const match = dialog.getByRole("option").filter({ hasText: "東の請求" });
  await openSearch();
  await search.dispatchEvent("compositionstart");
  await search.fill("明細.[4]");
  await search.press("Enter");
  assert.equal(await match.count(), 0);
  await search.dispatchEvent("compositionend");
  await search.press("Enter");
  await match.waitFor();
  assert.equal(await dialog.getByRole("option").count(), 1);
  assert.match((await match.textContent()) ?? "", /43 行/);
  await snapshot("ja-results");

  const shifted = "挿入した行\n" + text;
  writeFileSync(join(east, textPath), shifted);
  await match.click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: /ファイルが変更された/ })
    .waitFor();
  assert.match((await match.textContent()) ?? "", /43 行/);
  await snapshot("ja-stale");
  await dialog.getByRole("button", { name: "検索", exact: true }).click();
  await match.filter({ hasText: "44 行" }).waitFor();
  await search.press("Enter");
  await dialog.waitFor({ state: "hidden" });

  const targetLine = page.locator(".gc-host .view-line").filter({
    hasText: /東の請求/,
  });
  await targetLine.waitFor();
  await snapshot("ja-opened");
  await page.keyboard.insertText("確定 ");
  await targetLine.filter({ hasText: /確定/ }).waitFor();
  await page.keyboard.press("Control+s");
  const saved = page.locator(".gc-bar").filter({ hasText: "保存済み" });
  await saved.waitFor();
  assert.equal(
    readFileSync(join(east, textPath), "utf8"),
    shifted.replace("明細", "確定 明細"),
  );
  assert.equal(
    readFileSync(join(west, textPath), "utf8"),
    "西の請求 明細.[4]\n",
  );

  const saveWarning = dialog.getByRole("alert").filter({
    hasText: "編集中のファイルを保存してから、もう一度検索してください。",
  });
  await page.keyboard.insertText("入力途中");
  await targetLine.filter({ hasText: /入力途中/ }).waitFor();
  await openSearch();
  await search.fill("明細.[4]");
  await search.press("Enter");
  await match.waitFor();
  await search.press("Enter");
  await saveWarning.waitFor();
  await search.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await targetLine.filter({ hasText: /入力途中/ }).waitFor();
  await openSearch();
  await search.fill("east OK再開!");
  await search.press("Enter");
  await dialog
    .getByRole("option")
    .filter({ hasText: "売上 [Q4] $price.ts" })
    .waitFor();
  await search.press("Enter");
  await saveWarning.waitFor();
  await search.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await targetLine.filter({ hasText: /入力途中/ }).waitFor();
  await page.keyboard.press("Control+z");
  await saved.waitFor();
  logger.info(
    "OK: 同名セッションを分離し、IME確定後の本文検索で版を再照合して一致行を編集し、検索中も未保存の内容を保持する",
  );

  const longPath = join(east, "長い明細.txt");
  const longText = "明細の見出し\n" + "x".repeat(12000) + "末尾の照合用の語\n";
  writeFileSync(longPath, longText);
  await openSearch();
  await search.fill("末尾の照合用の語");
  await search.press("Enter");
  await dialog
    .getByRole("option")
    .filter({ hasText: "末尾の照合用の語" })
    .waitFor();
  await search.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  const excerpt = page
    .getByRole("status")
    .filter({ hasText: "2 行・12001 列" });
  await excerpt.getByText("末尾の照合用の語", { exact: true }).waitFor();
  await snapshot("ja-long-match");
  await page.locator(".gc-host[aria-busy=false]").waitFor();
  await page.locator(".gc-host :focus").first().waitFor({ state: "attached" });
  await page.keyboard.insertText("確認済み");
  await excerpt.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+s");
  await saved.waitFor();
  assert.equal(
    readFileSync(longPath, "utf8"),
    longText.replace("末尾", "確認済み末尾"),
  );

  const viewport = page.viewportSize();
  assert(viewport);
  const changeLanguage = async (language: "ja" | "en") => {
    await page.getByTestId("settings").click();
    await page.getByLabel("言語 / Language").selectOption(language);
    await page
      .locator(`html[lang="${language}"]`)
      .waitFor({ state: "attached" });
  };
  const reportPath = "reports/customer-billing-and-reconciliation-notes.txt";
  mkdirSync(join(east, "reports"));
  writeFileSync(
    join(east, reportPath),
    Array.from(
      { length: 108 },
      (_, index) => `Review receipt ${index + 1} before sending it.\n`,
    ).join(""),
  );
  await changeLanguage("en");
  await page.setViewportSize({ width: 820, height: 650 });
  await page.keyboard.press("Control+Shift+p");
  const commands = page.getByRole("combobox", { name: "Command palette" });
  await commands.fill("Find in worktree");
  const command = page.getByRole("option", { name: /Find in worktree/ });
  await command.click();
  const englishDialog = page.getByRole("dialog", { name: "Find in worktree" });
  const englishSearch = englishDialog.getByRole("combobox", {
    name: "Search file contents",
  });
  await englishSearch.fill("receipt");
  await englishDialog
    .getByRole("button", { name: "Search", exact: true })
    .click();
  await englishDialog
    .getByText("More matching lines are available.", { exact: true })
    .waitFor();
  const options = englishDialog.getByRole("option");
  assert.equal(await options.count(), 100);
  await englishSearch.press("ArrowDown");
  await englishDialog
    .getByRole("option", { selected: true })
    .filter({ hasText: "Line 2" })
    .waitFor();
  await snapshot("en-narrow-results");
  await englishDialog.getByRole("button", { name: "Search next" }).click();
  await options.first().filter({ hasText: "Line 101" }).waitFor();
  assert.equal(await options.count(), 8);
  await englishSearch.press("Enter");
  await englishDialog.waitFor({ state: "hidden" });
  await page
    .locator(".gc-host .view-line")
    .filter({ hasText: /Review\s+receipt\s+101\s+before/ })
    .waitFor();
  await page.setViewportSize(viewport);
  await changeLanguage("ja");
}
