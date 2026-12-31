import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const file = "intake.md";
const before = "# 受付 / Intake\n\n記録は次のとおりです。";
const after = "更新は担当者が確認します。\n";
const original = `${before}\n\n${after}`;
const screenshots = process.env.GROVE_TABLE_SCREENSHOTS;

async function copyEditorText(page: Page) {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+c");
  await page.waitForFunction(
    async () => (await navigator.clipboard.readText()) !== "",
  );
  const text = await page.evaluate(() => navigator.clipboard.readText());
  await page.keyboard.press("ArrowLeft");
  return text;
}

void test("Markdown の表をキーボードで挿入し、取り消しとやり直しのあとに更新して保存する", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-markdown-table-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repo = join(scratch, "repo");
  await mkdir(repo);
  await writeFile(join(repo, file), original);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  execFileSync("git", ["add", file], { cwd: repo });
  execFileSync("git", [...testGitIdentity, "commit", "-qm", "Initial"], {
    cwd: repo,
  });
  const service = new Service(join(scratch, "profile.sqlite"), () => {});
  const browser = await launchChromium();
  try {
    for (const { locale, width } of [
      { locale: "ja", width: 1280 },
      { locale: "en", width: 390 },
    ]) {
      await context.test(
        `${locale}、幅 ${width}px で表を挿入して配置を更新する`,
        async () => {
          const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
          const session = await service.api.create(
            repo,
            `受付の表 (${locale})`,
          );
          const path = join(session.cwd, file);
          const page = await browser.newPage({
            viewport: { width, height: 780 },
          });
          page.setDefaultTimeout(5_000);
          const pageErrors: string[] = [];
          page.on("pageerror", (error) => pageErrors.push(error.message));
          try {
            await page
              .context()
              .grantPermissions(["clipboard-read", "clipboard-write"]);
            await page.exposeFunction(
              "invoke",
              (method: string, ...args: unknown[]) => {
                assert(Object.hasOwn(service.api, method), method);
                const operation: unknown = Reflect.get(service.api, method);
                assert(typeof operation === "function", method);
                return Reflect.apply(operation, service.api, args);
              },
            );
            await page.addInitScript(
              ({ sessionId, file, locale }) => {
                if (window !== window.top) return;
                localStorage.setItem("grove.locale", locale);
                localStorage.setItem("current", JSON.stringify(sessionId));
                localStorage.setItem("editing", "true");
                localStorage.setItem("selected", JSON.stringify(file));
                window.grove = { invoke: window.invoke, on: () => () => {} };
              },
              { sessionId: session.id, file, locale },
            );
            await page.goto(
              new URL("../dist/index.html", import.meta.url).href,
            );
            const editor = page.locator('.gc-file-host[aria-busy="false"]');
            const name = label("Markdown の表", "Markdown table");
            const open = page.getByRole("button", { name, exact: true });
            const dialog = page.getByRole("dialog", { name, exact: true });
            const focusEditor = () =>
              page.waitForFunction(() =>
                Boolean(document.activeElement?.closest(".gc-file-host")),
              );
            const cells = [
              { name: label("見出し 1", "Header 1"), value: "品目" },
              { name: label("見出し 2", "Header 2"), value: "数量" },
              { name: label("1 行 1 列", "Row 1 column 1"), value: "ペン" },
              { name: label("1 行 2 列", "Row 1 column 2"), value: "3" },
              { name: label("2 行 1 列", "Row 2 column 1"), value: "ノート" },
              { name: label("2 行 2 列", "Row 2 column 2"), value: "5" },
            ];

            await editor.locator(".view-line").first().click();
            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await open.press("Enter");
            await dialog.waitFor();
            assert.equal(
              await dialog.getByRole("textbox").count(),
              cells.length,
            );
            for (const [index, cell] of cells.entries()) {
              if (index > 0) await page.keyboard.press("Tab");
              const textbox = dialog.getByRole("textbox", {
                name: cell.name,
                exact: true,
              });
              assert(
                await textbox.evaluate((el) => el === document.activeElement),
                cell.name,
              );
              await page.keyboard.press("Control+a");
              await page.keyboard.insertText(cell.value);
              assert.equal(await textbox.inputValue(), cell.value);
            }
            assert.equal(
              await page.evaluate(() =>
                window.dispatchEvent(
                  new Event("beforeunload", { cancelable: true }),
                ),
              ),
              false,
            );
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-insert.png`,
              });
            await dialog
              .getByRole("button", {
                name: label("挿入", "Insert"),
                exact: true,
              })
              .press("Enter");
            await dialog.waitFor({ state: "hidden" });
            await focusEditor();

            const inserted = await copyEditorText(page);
            assert(inserted.startsWith(`${before}\n\n`));
            assert(inserted.endsWith(`\n\n${after}`));
            const insertedTable = inserted.slice(
              before.length + 2,
              -(after.length + 2),
            );
            assert.match(
              insertedTable,
              /^\| *品目 *\| *数量 *\|\n\| *-{3,} *\| *-{3,} *\|\n\| *ペン *\| *3 *\|\n\| *ノート *\| *5 *\|$/,
            );
            await page.keyboard.press("Control+z");
            assert.equal(await copyEditorText(page), original);
            await page.keyboard.press("Control+y");
            assert.equal(await copyEditorText(page), inserted);

            await page.keyboard.press("Control+Home");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await open.press("Enter");
            await dialog.waitFor();
            for (const cell of cells) {
              const textbox = dialog.getByRole("textbox", {
                name: cell.name,
                exact: true,
              });
              assert.equal(await textbox.inputValue(), cell.value);
            }
            const quantity = dialog.getByRole("textbox", {
              name: label("1 行 2 列", "Row 1 column 2"),
              exact: true,
            });
            await quantity.fill("4");
            const alignment = dialog.getByRole("combobox", {
              name: label("2 列目の配置", "Column 2 alignment"),
              exact: true,
            });
            assert(
              await alignment.evaluate(
                (element) =>
                  element.clientWidth >=
                  (element.parentElement?.clientWidth ?? Infinity) * 0.9,
              ),
              "配置の選択欄をセル幅で表示する",
            );
            await alignment.selectOption({ label: label("右揃え", "Right") });
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-update.png`,
              });
            await dialog
              .getByRole("button", {
                name: label("更新", "Update"),
                exact: true,
              })
              .press("Enter");
            await dialog.waitFor({ state: "hidden" });
            await focusEditor();
            const updated = await copyEditorText(page);
            assert(updated.startsWith(`${before}\n\n`));
            assert(updated.endsWith(`\n\n${after}`));
            const updatedTable = updated.slice(
              before.length + 2,
              -(after.length + 2),
            );
            assert.match(
              updatedTable,
              /^\| *品目 *\| *数量 *\|\n\| *-{3,} *\| *-{3,}: *\|\n\| *ペン *\| *4 *\|\n\| *ノート *\| *5 *\|$/,
            );

            const editorFrame = page.locator(".gc-file-editor");
            const preview = page.locator(".document-preview");
            await editorFrame
              .getByRole("button", {
                name: label("プレビュー", "Preview"),
                exact: true,
              })
              .press("Enter");
            const table = preview.getByRole("table");
            await table.waitFor();
            assert.deepEqual(
              await table.getByRole("columnheader").allTextContents(),
              ["品目", "数量"],
            );
            assert.deepEqual(await table.getByRole("cell").allTextContents(), [
              "ペン",
              "4",
              "ノート",
              "5",
            ]);
            assert.equal(
              await table
                .getByRole("cell", { name: "4", exact: true })
                .getAttribute("align"),
              "right",
            );
            assert(
              await preview
                .getByText("記録は次のとおりです。", { exact: true })
                .isVisible(),
            );
            assert(
              await preview
                .getByText(after.trim(), { exact: true })
                .isVisible(),
            );
            assert.equal(await readFile(path, "utf8"), original);
            if (screenshots)
              await page.screenshot({
                path: `${screenshots}-${locale}-preview.png`,
              });
            await editorFrame
              .getByRole("button", {
                name: label("閉じる", "Close"),
                exact: true,
              })
              .press("Enter");
            await preview.waitFor({ state: "hidden" });
            await editor.locator(".view-line").first().click();
            await page.keyboard.press("Control+s");
            await editorFrame
              .getByText(label("保存済み", "Saved"), { exact: true })
              .waitFor();
            assert.equal(await readFile(path, "utf8"), updated);
            assert.equal(await readFile(join(repo, file), "utf8"), original);
            assert.deepEqual(pageErrors, []);
          } catch (error) {
            if (screenshots)
              await page
                .screenshot({ path: `${screenshots}-${locale}-error.png` })
                .catch(() => {});
            throw error;
          } finally {
            await page.close();
          }
        },
      );
    }
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
