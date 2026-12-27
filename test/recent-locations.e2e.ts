import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-recent-locations-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const file =
  "src/worktree-analysis/session-resumption/desktop-editor/position-history/会計処理の横断検索/記録.txt";
const text =
  "\ufeff最初の行\r\n🪴 first marker\r\n別の行\r\nsecond marker\r\n末尾\r\n" +
  " ".repeat(10_001) +
  "distant marker\r\n";
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(dirname(join(repository, file)), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  writeFileSync(join(repository, ".gitattributes"), "*.txt -text\n");
  writeFileSync(join(repository, file), text);
  writeFileSync(join(repository, "other.txt"), "別のファイル\n");
  for (const file of ["wheel.txt", "scrollbar.txt"])
    writeFileSync(
      join(repository, file),
      Array.from({ length: 240 }, (_, index) => `${file} ${index + 1}\n`).join(
        "",
      ),
    );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const east = await service.api.create(repository, "東の作業");
  const west = await service.api.create(repository, "西の作業");
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
  });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      const operation: unknown =
        Object.hasOwn(service.api, method) && Reflect.get(service.api, method);
      assert(typeof operation === "function", method);
      return Reflect.apply(operation, service.api, args);
    },
  );
  await page.addInitScript(
    ({ session, path }) => {
      if (localStorage.getItem("current") === null) {
        localStorage.setItem("current", JSON.stringify(session));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
        localStorage.setItem(
          "grove.recentFiles",
          JSON.stringify([{ sessionId: session, paths: [path] }]),
        );
      }
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { session: east.id, path: file },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  const editor = page.locator('.gc-file-host[aria-busy="false"]');
  await editor.waitFor();

  async function openHistory() {
    await page
      .getByRole("button", { name: "最近開いたファイル", exact: true })
      .click();
    const recentFiles = page.getByRole("dialog", {
      name: "最近開いたファイル",
      exact: true,
    });
    await recentFiles
      .getByRole("button", { name: "最近の位置", exact: true })
      .click();
    const history = page.getByRole("dialog", {
      name: "最近の位置",
      exact: true,
    });
    await history.waitFor();
    return history;
  }

  async function jumpTo(query: string) {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page
      .getByRole("button", { name: "作業ツリー内を検索", exact: true })
      .click();
    const search = page.getByRole("combobox", { name: "本文を検索" });
    await search.fill(query);
    await search.press("Enter");
    await page.getByRole("option").filter({ hasText: query }).click();
    await search.waitFor({ state: "hidden" });
    await editor.locator(":focus").first().waitFor({ state: "attached" });
  }

  const screenshots = process.env.GROVE_RECENT_LOCATION_SCREENSHOTS;
  let history = await openHistory();
  await history.getByText("このセッションに最近の位置はありません。").waitFor();
  await history
    .getByRole("button", { name: "最近開いたファイル", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "最近開いたファイル", exact: true })
    .getByRole("button", { name: file, exact: true })
    .waitFor();
  await page.keyboard.press("Escape");

  await jumpTo("first marker");
  await jumpTo("second marker");
  await page.keyboard.press("ArrowRight");
  history = await openHistory();
  const locations = history.getByRole("list").getByRole("button");
  await history
    .getByRole("button", { name: /記録\.txt.*2 行.*4 列/ })
    .waitFor();
  await history
    .getByRole("button", { name: /記録\.txt.*4 行.*1 列/ })
    .waitFor();
  assert.equal(await locations.count(), 2);
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
  const firstLocation = history.getByRole("button", { name: /2 行.*4 列/ });
  assert.equal(
    await history
      .getByRole("checkbox", { name: "編集箇所だけ" })
      .evaluate((checkbox) => checkbox === document.activeElement),
    true,
  );
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(
    await firstLocation.evaluate((button) => button === document.activeElement),
    true,
  );
  await page.keyboard.press("Enter");
  await history.waitFor({ state: "hidden" });
  await editor.locator(":focus").first().waitFor({ state: "attached" });
  await page.keyboard.insertText("edited-");
  await editor
    .locator(".view-line")
    .getByText("別の行", { exact: true })
    .click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("undo-this");
  await editor.locator(".view-line").filter({ hasText: "undo-this" }).waitFor();
  await page.keyboard.press("Control+z");
  await editor
    .locator(".view-line")
    .filter({ hasText: "undo-this" })
    .waitFor({ state: "detached" });
  await editor
    .locator(".view-line")
    .filter({ hasText: "edited-first marker" })
    .waitFor();
  await page.keyboard.press("Control+s");
  await page
    .getByRole("button", { name: "保存", exact: true })
    .and(page.locator(":disabled"))
    .waitFor();
  const saved = text.replace("first marker", "edited-first marker");
  assert.equal(readFileSync(join(east.cwd, file), "utf8"), saved);
  assert.equal(readFileSync(join(west.cwd, file), "utf8"), text);

  history = await openHistory();
  await history.getByRole("button", { name: /4 行.*2 列.*閲覧/ }).waitFor();
  await history.getByRole("checkbox", { name: "編集箇所だけ" }).check();
  const edited = history.getByRole("button", { name: /2 行.*編集/ });
  await edited.waitFor();
  assert.equal(await locations.count(), 1);
  const editColumn = Number(
    (await edited.getAttribute("aria-label"))?.match(/([0-9]+) 列/)?.[1],
  );
  assert(
    editColumn >= 4 && editColumn <= 10,
    "取り消し後に保存した変更文字の位置を記録する",
  );
  await edited.click();
  await history.waitFor({ state: "hidden" });
  await editor.locator(":focus").first().waitFor({ state: "attached" });

  const savedLine = saved.split("\r\n")[1];
  const expectedDraft =
    savedLine.slice(0, editColumn - 1) +
    "unsaved-" +
    savedLine.slice(editColumn - 1);
  await page.keyboard.insertText("unsaved-");
  history = await openHistory();
  await history.getByRole("checkbox", { name: "編集箇所だけ" }).check();
  await edited.click();
  await history
    .getByRole("alert")
    .filter({ hasText: "編集中のファイルを保存" })
    .waitFor();
  await page.keyboard.press("Escape");
  await editor
    .locator(".view-line")
    .filter({ hasText: expectedDraft })
    .waitFor();
  assert.equal(readFileSync(join(east.cwd, file), "utf8"), saved);
  await editor.locator(".view-line").filter({ hasText: expectedDraft }).click();
  await page.keyboard.press("Control+z");
  await page
    .getByRole("button", { name: "保存", exact: true })
    .and(page.locator(":disabled"))
    .waitFor();

  const external = saved.replace("\ufeff", "\ufeff外で行を追加\r\n");
  writeFileSync(join(east.cwd, file), external);
  history = await openHistory();
  await history.getByRole("checkbox", { name: "編集箇所だけ" }).check();
  await edited.click();
  await history
    .getByRole("alert")
    .filter({ hasText: "記録した位置を確認できませんでした" })
    .waitFor();
  await history
    .getByRole("alert")
    .filter({ hasText: "変更を再読み込み" })
    .waitFor();
  assert.equal(readFileSync(join(east.cwd, file), "utf8"), external);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "変更を再読み込み", exact: true })
    .click();
  await editor
    .locator(".view-line")
    .filter({ hasText: "外で行を追加" })
    .waitFor();
  assert.equal(readFileSync(join(east.cwd, file), "utf8"), external);

  await jumpTo("distant marker");
  history = await openHistory();
  await history.getByRole("button", { name: /7 行.*10002 列/ }).click();
  await history.waitFor({ state: "hidden" });
  await page
    .locator(".grove-code output code")
    .filter({ hasText: "distant marker" })
    .waitFor();

  const sessions = page.getByRole("region", { name: "セッション一覧" });
  await sessions.getByRole("button", { name: /西の作業/ }).click();
  history = await openHistory();
  await history.getByText("このセッションに最近の位置はありません。").waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  const tree = page.getByRole("region", { name: "ファイル一覧", exact: true });
  const treeFile = (path: string) =>
    tree.getByRole("button", { name: path, exact: true });
  for (const path of ["wheel.txt", "scrollbar.txt"]) {
    await treeFile(path).click();
    await editor
      .locator(".view-line")
      .getByText(path + " 1", { exact: true })
      .waitFor();
    assert.equal(await editor.locator(":focus").count(), 0);
    if (path === "wheel.txt") {
      await editor.hover();
      await page.mouse.wheel(0, 1500);
    } else {
      await editor.hover();
      const scrollbar = await editor
        .locator(".scrollbar.vertical")
        .first()
        .boundingBox();
      assert(scrollbar);
      await page.mouse.click(
        scrollbar.x + scrollbar.width / 2,
        scrollbar.y + scrollbar.height * 0.75,
      );
    }
    await editor
      .locator(".view-line")
      .getByText(path + " 1", { exact: true })
      .waitFor({ state: "detached" });
    await treeFile("other.txt").click();
    history = await openHistory();
    const scrolled = history.getByRole("button", {
      name: new RegExp(path + ".*[0-9]+ 行"),
    });
    await scrolled.waitFor();
    const description = await scrolled.getAttribute("aria-label");
    assert(
      Number(description?.match(/([0-9]+) 行/)?.[1]) > 1,
      description ?? "現在のスクロール位置",
    );
    await page.keyboard.press("Escape");
  }
  await sessions.getByRole("button", { name: /東の作業/ }).click();

  await page.evaluate(() => localStorage.setItem("grove.locale", "en"));
  await page.setViewportSize({ width: 560, height: 670 });
  await page.reload();
  await page
    .getByRole("button", { name: "Recent files", exact: true })
    .waitFor();
  await page.keyboard.press("Control+Shift+p");
  const commands = page.getByRole("combobox", { name: "Command palette" });
  await commands.fill("Recent locations");
  await page
    .locator(".palette .selected")
    .filter({ hasText: "Recent locations" })
    .waitFor();
  await commands.press("Enter");
  const english = page.getByRole("dialog", {
    name: "Recent locations",
    exact: true,
  });
  const narrowLocation = english.getByRole("button", {
    name: /Line 2, column [0-9]+.*Edited/,
  });
  await narrowLocation.waitFor();
  assert.equal(
    await narrowLocation.evaluate((row) => {
      const path = row.querySelector(".font-mono");
      const coordinates = row.querySelector(".text-right");
      return (
        !!path &&
        !!coordinates &&
        path.scrollWidth <= path.clientWidth + 1 &&
        path.getBoundingClientRect().right <=
          coordinates.getBoundingClientRect().left
      );
    }),
    true,
    "狭い画面で長いパスが行と列の表示に重ならない",
  );
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-en-narrow.png` });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
