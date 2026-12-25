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
  logger.info(
    "OK: 再起動後にペイン幅と編集位置を復元し、F6で元の位置から編集を再開できる",
  );
  logger.info(
    "OK: キーボードフォーカスの復帰、同名セッションの選択、日本語や記号を含むパスの編集",
  );
}
