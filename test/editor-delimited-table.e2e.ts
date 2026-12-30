import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const temporary = await mkdtemp(join(tmpdir(), "grove-delimited-table-"));
process.env.ADE_WORKTREES = join(temporary, "trees");
const repository = join(temporary, "repo");
const csvPath = "orders.csv";
const tsvPath = "notes.tsv";
const mixedPath = "mixed.csv";
const widePath = "wide.csv";
const largePath = "large.csv";
const legacyPath = "encoded.csv";
const legacyValue = "伝票の詳細".repeat(14) + "末尾の値";
const tallHeader = `"${Array.from({ length: 81 }, (_, line) => `header ${line + 1}`).join("\n")}"`;
const original =
  '\uFEFFnumber,name\r\n001,receipt\r\n002,"\r\n  untouched ""quoted""  "';
const withDraft = original.replace("receipt", "receipt draft");
const edited = withDraft.replace("001,", "009,");
const tsv = 'id\tvalue\n007\t"literal, text"\n';
const screenshots = process.env.GROVE_DELIMITED_TABLE_SCREENSHOTS;
const service = new Service(join(temporary, "profile.sqlite"), () => {});
const browser = await launchChromium();
const errors: string[] = [];

async function openFile(
  session: string,
  path: string,
  locale: "ja" | "en",
  width: number,
) {
  const page = await browser.newPage({ viewport: { width, height: 680 } });
  page.setDefaultTimeout(8_000);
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
    ({ session, path, locale }) => {
      if (window !== window.top) return;
      localStorage.setItem("grove.locale", locale);
      localStorage.setItem("current", JSON.stringify(session));
      localStorage.setItem("selected", JSON.stringify(path));
      localStorage.setItem("editing", "true");
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { session, path, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  return page;
}

async function openTable(page: Page, locale: "ja" | "en") {
  const labels =
    locale === "ja"
      ? {
          actions: "このファイルの操作",
          search: "ファイルの操作を検索",
          table: "表で編集",
        }
      : {
          actions: "Actions for this file",
          search: "Search file actions",
          table: "Edit as table",
        };
  await page.getByRole("button", { name: labels.actions, exact: true }).click();
  await page.getByRole("searchbox", { name: labels.search }).fill("CSV");
  await page
    .getByRole("button", { name: labels.table, exact: true })
    .press("Enter");
  const dialog = page.getByRole("dialog", { name: labels.table });
  await dialog.waitFor();
  return dialog;
}

try {
  await mkdir(repository);
  await Promise.all([
    writeFile(join(repository, csvPath), original),
    writeFile(join(repository, tsvPath), tsv),
    writeFile(join(repository, mixedPath), "a,b\r\n1,2\n"),
    writeFile(
      join(repository, widePath),
      Array.from({ length: 42 }, (_, row) =>
        Array.from({ length: 14 }, (_, column) =>
          row === 0 && column === 0 ? tallHeader : `${row + 1}-${column + 1}`,
        ).join(","),
      ).join("\n"),
    ),
    writeFile(join(repository, largePath), "a".repeat(512 * 1024 + 1)),
    writeFile(
      join(repository, legacyPath),
      Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(`列,名前\r\n1,${legacyValue}`, "utf16le"),
      ]),
    ),
  ]);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(
    repository,
    "CSV と TSV を表で編集する",
  );
  const worktreeFile = join(session.cwd, csvPath);

  const japanese = await openFile(session.id, csvPath, "ja", 1040);
  const actions = japanese.getByRole("button", {
    name: "このファイルの操作",
    exact: true,
  });
  const search = japanese.getByRole("searchbox", {
    name: "ファイルの操作を検索",
  });
  const editor = japanese.locator('.gc-file-host[aria-busy="false"]');
  await editor.locator(".view-line").filter({ hasText: "001,receipt" }).click();
  await japanese.keyboard.press("End");
  const protocol = await japanese.context().newCDPSession(japanese);
  async function compose(text: string) {
    await protocol.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    await editor
      .locator(".view-line")
      .filter({ hasText: "receipt" + text })
      .waitFor();
  }
  async function assertComposing(text: string) {
    assert.equal(await editor.getAttribute("data-editor-composing"), "true");
    assert(
      await editor.evaluate((node) => node.contains(document.activeElement)),
    );
    assert.equal(
      await editor
        .locator(".view-line")
        .filter({ hasText: "receipt" + text })
        .count(),
      1,
    );
  }
  await compose("へん");
  await actions.click();
  assert.equal(await search.count(), 0);
  await assertComposing("へん");
  await compose("変換");
  await protocol.send("Input.imeSetComposition", {
    text: "",
    selectionStart: 0,
    selectionEnd: 0,
  });
  await editor
    .locator(".view-line")
    .filter({ hasText: /001,receipt$/ })
    .waitFor();
  await actions.click();
  await search.fill("CSV");
  await editor.locator(".view-line").filter({ hasText: "001,receipt" }).click();
  await japanese.keyboard.press("End");
  await compose("へんしゅう");
  const editTable = japanese.getByRole("button", {
    name: "表で編集",
    exact: true,
  });
  await editTable.click();
  assert.equal(
    await japanese.getByRole("dialog", { name: "表で編集" }).count(),
    0,
  );
  await assertComposing("へんしゅう");
  await compose("編集中");
  if (screenshots)
    await japanese.screenshot({ path: `${screenshots}-composition.png` });
  await protocol.send("Input.insertText", { text: " draft" });
  await protocol.detach();
  await editor
    .locator(".view-line")
    .filter({ hasText: "receipt draft" })
    .waitFor();
  await editTable.click();
  let table = japanese.getByRole("dialog", { name: "表で編集" });
  await table.getByText("receipt draft", { exact: true }).waitFor();
  await table.getByRole("checkbox", { name: "1 行目を見出しに使う" }).check();
  await table.getByRole("columnheader").filter({ hasText: "number" }).waitFor();
  await table.getByRole("button", { name: "2 行 2 列", exact: true }).focus();
  await japanese.keyboard.press("ArrowLeft");
  assert(
    await table
      .getByRole("button", { name: "2 行 1 列", exact: true })
      .evaluate((element) => document.activeElement === element),
  );
  await japanese.keyboard.press("Enter");
  const input = table.getByRole("textbox", { name: "2 行 1 列" });
  assert(await input.evaluate((element) => document.activeElement === element));
  await input.fill("009");
  await input.dispatchEvent("compositionstart", { data: "" });
  await input.press("Escape");
  await input.press("Control+Enter");
  assert.equal(await input.inputValue(), "009");
  assert.equal(await table.getByText(/セルを確定するか/).count(), 0);
  await input.dispatchEvent("compositionend", { data: "009" });
  await input.press("Escape");
  await table.getByText(/セルを確定するか/).waitFor();
  assert.equal(await input.inputValue(), "009");
  await input.press("Control+s");
  assert.deepEqual(await readFile(worktreeFile), Buffer.from(original));
  if (screenshots) await japanese.screenshot({ path: `${screenshots}-ja.png` });
  await input.press("Control+Enter");
  await table.getByText("009", { exact: true }).waitFor();
  await japanese.keyboard.press("Escape");
  await table.waitFor({ state: "hidden" });

  await japanese.keyboard.press("Control+z");
  await editor
    .locator(".view-line")
    .filter({ hasText: /^001,receipt\sdraft$/ })
    .waitFor();
  await japanese.keyboard.press("Control+y");
  await editor
    .locator(".view-line")
    .filter({ hasText: /^009,receipt\sdraft$/ })
    .waitFor();
  table = await openTable(japanese, "ja");
  await table.getByText("receipt draft", { exact: true }).waitFor();
  await japanese.keyboard.press("Control+s");
  await table.getByText("保存済み", { exact: true }).waitFor();
  assert.deepEqual(await readFile(worktreeFile), Buffer.from(edited));
  assert.deepEqual(
    await readFile(join(repository, csvPath)),
    Buffer.from(original),
  );

  const alternate = await openFile(session.id, csvPath, "en", 650);
  const stale = await openTable(alternate, "en");
  await stale.getByRole("button", { name: "Row 2, column 1" }).press("Enter");
  await stale.getByRole("textbox", { name: "Row 2, column 1" }).fill("088");
  await stale.getByRole("button", { name: "Apply", exact: true }).click();
  const external = edited.replace("receipt draft", "outside");
  await writeFile(worktreeFile, external);
  await alternate.keyboard.press("Control+s");
  await stale.getByRole("alert").waitFor();
  assert.deepEqual(await readFile(worktreeFile), Buffer.from(external));
  await stale.getByText("088", { exact: true }).waitFor();
  await alternate.keyboard.press("Escape");
  await alternate
    .locator(".gc-file-host .view-line")
    .filter({ hasText: "088,receipt" })
    .waitFor();

  const english = await openFile(session.id, tsvPath, "en", 620);
  const tabular = await openTable(english, "en");
  await tabular.getByText('"literal, text"', { exact: true }).waitFor();
  await tabular.getByRole("button", { name: "Row 2, column 2" }).press("Enter");
  const tsvInput = tabular.getByRole("textbox", { name: "Row 2, column 2" });
  await tsvInput.fill("trailing\tcolumn\nrow");
  await tabular.getByText("Cell input pending", { exact: true }).waitFor();
  await tabular.getByRole("button", { name: "Save", exact: true }).click();
  await tabular
    .getByText("Apply or cancel the cell input first.", { exact: true })
    .waitFor();
  assert.equal(await readFile(join(session.cwd, tsvPath), "utf8"), tsv);
  await tabular
    .getByRole("button", { name: "Apply", exact: true })
    .press("Enter");
  await tabular
    .getByRole("alert")
    .filter({ hasText: "TSV cells cannot contain" })
    .waitFor();
  assert.equal(await tsvInput.inputValue(), "trailing\tcolumn\nrow");
  assert.equal(
    await english.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
    false,
  );
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-en-narrow.png` });
  await tabular
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await tabular.getByText('"literal, text"', { exact: true }).waitFor();

  assert.equal(
    await english.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
    true,
  );
  await tabular.getByRole("button", { name: "Row 2, column 1" }).press("Enter");
  await tabular.getByRole("textbox", { name: "Row 2, column 1" }).fill("0008");
  await english.keyboard.press("Control+Enter");
  await english.keyboard.press("Meta+s");
  await tabular.getByText("Saved", { exact: true }).waitFor();
  assert.deepEqual(
    await readFile(join(session.cwd, tsvPath)),
    Buffer.from(tsv.replace("007", "0008")),
  );

  const mixed = await openFile(session.id, mixedPath, "en", 650);
  const mixedDialog = await openTable(mixed, "en");
  await mixedDialog.getByText(/uniform LF or CRLF/).waitFor();
  const large = await openFile(session.id, largePath, "en", 650);
  const largeDialog = await openTable(large, "en");
  await largeDialog.getByText(/512 KiB of text/).waitFor();

  const wide = await openFile(session.id, widePath, "en", 620);
  const paged = await openTable(wide, "en");
  const headers = paged.getByRole("checkbox", {
    name: "Use first row as headers",
  });
  await headers.check();
  await paged
    .getByRole("button", { name: "Row 2, column 1", exact: true })
    .click();
  await paged.getByRole("textbox", { name: "Row 2, column 1" }).waitFor();
  await paged.getByRole("button", { name: "Cancel", exact: true }).click();
  await headers.uncheck();

  await paged
    .getByText("Rows 1–40 / 42 · Columns 1–12 / 14", { exact: true })
    .waitFor();
  await paged.getByRole("button", { name: "Next rows", exact: true }).click();
  await paged
    .getByRole("button", { name: "Next columns", exact: true })
    .click();
  await paged
    .getByRole("button", { name: "Row 42, column 14", exact: true })
    .waitFor();
  await paged
    .getByText("Rows 41–42 / 42 · Columns 13–14 / 14", { exact: true })
    .waitFor();

  const legacy = await openFile(session.id, legacyPath, "ja", 860);
  await legacy
    .getByRole("button", { name: "UTF-16（BOM 付き）", exact: true })
    .click();
  const readOnly = await openTable(legacy, "ja");
  await readOnly.getByText("読み取り専用", { exact: true }).waitFor();
  await readOnly
    .getByRole("button", { name: "2 行 2 列", exact: true })
    .press("Enter");
  const detail = readOnly.getByRole("textbox", {
    name: "2 行 2 列",
    exact: true,
  });
  assert.equal(await detail.inputValue(), legacyValue);
  assert(
    await detail.evaluate(
      (element) => element instanceof HTMLTextAreaElement && element.readOnly,
    ),
  );
  assert.equal(
    await readOnly.getByRole("button", { name: "確定", exact: true }).count(),
    0,
  );
  assert.deepEqual(errors, []);
} catch (error) {
  const page = browser.contexts().at(-1)?.pages().at(-1);
  if (screenshots && page)
    await page
      .screenshot({ path: `${screenshots}-failure.png` })
      .catch(() => {});
  throw error;
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(temporary, { recursive: true, force: true });
}
