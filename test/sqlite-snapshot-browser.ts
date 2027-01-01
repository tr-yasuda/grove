import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const root = mkdtempSync(join(tmpdir(), "grove-sqlite-browser-"));
const repository = join(root, "repo");
process.env.ADE_WORKTREES = join(root, "trees");
const service = new Service(join(root, "sessions.sqlite"), () => {});
const screenshots = process.env.GROVE_SQLITE_SCREENSHOTS;

try {
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  writeFileSync(join(repository, "notes.db"), "UTF-8 のメモ\n");
  const fixture = new DatabaseSync(join(repository, "snapshot.sqlite"), {
    enableForeignKeyConstraints: false,
  });
  fixture.exec(`
    CREATE TABLE shadowed (rowid, oid, _rowid_);
    INSERT INTO shadowed VALUES (NULL, 'NULL', x'41');
    CREATE TABLE record_data (
      batch TEXT, item TEXT, amount INTEGER, payload BLOB, note TEXT,
      ${Array.from({ length: 19 }, (_, index) => "metric" + index + " INTEGER").join(", ")},
      origin TEXT
    );
    INSERT INTO record_data(batch,item,amount,payload,note,origin) VALUES
      ('new','first',1,x'1100',printf('%0520d',0)||'first-end','source A'),
      ('old','skipped',2,x'2200','hidden','source B'),
      ('new','third',9223372036854775807,x'3300',printf('%0520d',0)||'third-end','source C');
    CREATE TABLE "取引先" (name TEXT, city TEXT, region TEXT, code TEXT, PRIMARY KEY(code, region));
    INSERT INTO "取引先" VALUES ('Grove商事', '東京', 'JP', 'grove-jp');
    CREATE TABLE "明細""2026" (
      id INTEGER PRIMARY KEY, item TEXT, status TEXT, attachment BLOB,
      "part  code" TEXT, "part code" TEXT,
      previous_id INTEGER REFERENCES "明細""2026",
      old_reference INTEGER REFERENCES "旧テーブル"(id),
      FOREIGN KEY("part  code", "part code") REFERENCES "取引先"
    );
    INSERT INTO "明細""2026" VALUES
      (9223372036854775807, '青いノート / Blue notebook', '出荷済み', zeroblob(1048576), 'grove-jp', 'JP', NULL, 17);
  `);
  fixture.close();
  const wal = new DatabaseSync(join(repository, "live.sqlite"));
  wal.exec("PRAGMA journal_mode=WAL; CREATE TABLE pending (value)");
  wal.close();
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "注文の静止コピー");
  const file = join(session.cwd, "snapshot.sqlite");
  const original = readFileSync(file);
  const directoryBefore = readdirSync(session.cwd);
  const browser = await launchChromium();
  const pageErrors: string[] = [];
  let snapshotReads = 0;
  let blockReload: Promise<void> | undefined;

  async function open(page: Page, locale: "ja" | "en") {
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        assert(Object.hasOwn(service.api, method), method);
        if (method === "sqliteSnapshot") {
          const [id, path] = args;
          assert(typeof id === "string" && typeof path === "string");
          snapshotReads++;
          await blockReload;
          const result = await service.api.sqliteSnapshot(id, path);
          // Playwright's callable bridge doesn't transfer ArrayBuffer values.
          return result.kind === "sqlite"
            ? { ...result, bytes: Buffer.from(result.bytes).toString("base64") }
            : result;
        }
        const operation: unknown = Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await page.addInitScript(
      ({ id, language }) => {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("grove.locale", language);
        window.grove = {
          async invoke(method, ...args) {
            const result: unknown = await window.invoke(method, ...args);
            if (
              result &&
              typeof result === "object" &&
              "kind" in result &&
              result.kind === "sqlite" &&
              "bytes" in result &&
              typeof result.bytes === "string"
            ) {
              return {
                ...result,
                bytes: Uint8Array.from(atob(result.bytes), (byte) =>
                  byte.charCodeAt(0),
                ).buffer,
              };
            }
            return result;
          },
          on: () => () => {},
        };
      },
      { id: session.id, language: locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.getByTitle("snapshot.sqlite", { exact: true }).click();
  }

  async function inspectRecord(page: Page, locale: "ja" | "en") {
    const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
    const preview = page.getByRole("region", {
      name: label("SQLite スナップショット", "SQLite snapshot"),
    });
    await preview
      .getByRole("combobox", { name: label("テーブル", "Table"), exact: true })
      .selectOption({ label: "record_data" });
    await preview.getByRole("cell", { name: "skipped", exact: true }).waitFor();
    await preview
      .getByText(label("行を絞り込む", "Filter rows"), { exact: true })
      .press("Enter");
    const value = preview.getByRole("textbox", {
      name: label("値", "Value"),
      exact: true,
    });
    await value.fill("new");
    await preview
      .getByRole("button", {
        name: label("絞り込む", "Apply filter"),
        exact: true,
      })
      .press("Enter");
    await preview
      .getByRole("button", { name: label("解除", "Clear filter") })
      .waitFor();
    await preview.getByRole("cell", { name: "third", exact: true }).waitFor();
    assert.equal(
      await preview.getByRole("cell", { name: "skipped", exact: true }).count(),
      0,
    );
    const name = label("行の詳細", "Row details");
    const button = preview.getByRole("button", { name, exact: true });
    const reads = snapshotReads;
    await button.press("Enter");
    const dialog = page.getByRole("dialog", { name });
    await dialog.getByText(/first-end/).waitFor();
    await dialog
      .getByRole("button", { name: label("次の行", "Next row"), exact: true })
      .press("Enter");
    await dialog.getByText(/third-end/).waitFor();
    await dialog.getByText("9223372036854775807", { exact: true }).waitFor();
    await dialog.getByText(/3300/).waitFor();
    assert.equal(await dialog.getByText(/first-end/).count(), 0);
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-record-" + locale + ".png",
      });
    await dialog
      .getByRole("button", { name: label("次の列ページ", "Next column page") })
      .press("Enter");
    await dialog.getByText("source C", { exact: true }).waitFor();
    if (screenshots)
      await page.screenshot({ path: screenshots + "-last-" + locale + ".png" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await button.evaluate((el) => el === document.activeElement));
    assert.equal(await value.inputValue(), "new");
    assert.equal(snapshotReads, reads);

    await preview
      .getByRole("combobox", { name: label("テーブル", "Table"), exact: true })
      .selectOption({ label: "shadowed" });
    await preview
      .getByRole("columnheader", { name: "_rowid_", exact: true })
      .waitFor();
    await button.press("Enter");
    await dialog
      .getByText(/同じ行を照合できない|could not be identified reliably/)
      .waitFor();
    const row = (name: string) =>
      dialog
        .getByRole("row")
        .filter({ has: page.getByRole("rowheader", { name, exact: true }) });
    assert.deepEqual(await row("rowid").getByRole("cell").allTextContents(), [
      "NULL",
      "NULL",
    ]);
    assert.deepEqual(await row("oid").getByRole("cell").allTextContents(), [
      "—",
      "NULL",
    ]);
    if (screenshots)
      await page.screenshot({
        path: screenshots + "-fallback-" + locale + ".png",
      });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }

  try {
    const japanese = await browser.newPage({
      viewport: { width: 1440, height: 880 },
    });
    await open(japanese, "ja");
    await inspectRecord(japanese, "ja");
    const preview = japanese.getByRole("region", {
      name: "SQLite スナップショット",
    });
    const table = preview.getByRole("combobox", {
      name: "テーブル",
      exact: true,
    });
    await table.selectOption({ label: '明細"2026' });
    await preview
      .getByRole("cell", { name: "9223372036854775807", exact: true })
      .waitFor();
    await preview
      .getByRole("cell", { name: "BLOB (1048576 B)", exact: true })
      .waitFor();
    const definition = preview.getByText("テーブル定義", { exact: true });
    await definition.press("Enter");
    await preview.getByText(/CREATE TABLE "明細""2026"/).waitFor();
    if (screenshots)
      await japanese.screenshot({ path: `${screenshots}-ja.png` });

    await definition.press("Enter");
    await preview.getByText("外部キー", { exact: true }).press("Enter");
    const references = preview.getByRole("region", { name: "参照先" });
    await preview
      .getByRole("columnheader", { name: "#6 part code", exact: true })
      .waitFor();
    await references.getByText("part code → code", { exact: true }).waitFor();
    await references
      .getByText("#6 part code → region", { exact: true })
      .waitFor();
    await references.getByText("（自己参照）", { exact: true }).waitFor();
    await references
      .getByText("（コピー内にテーブルがありません）", { exact: true })
      .waitFor();
    assert.equal(await references.getByRole("button").count(), 1);
    if (screenshots)
      await japanese.screenshot({ path: `${screenshots}-ja-related.png` });
    const readsBeforeNavigation = snapshotReads;
    await references
      .getByRole("button", { name: "取引先を開く" })
      .press("Enter");
    await preview.getByRole("cell", { name: "東京", exact: true }).waitFor();
    assert.equal(
      await table.evaluate((element) => element === document.activeElement),
      true,
    );
    const referencedBy = preview.getByRole("region", { name: "参照元" });
    await referencedBy
      .getByText("#6 part code → region", { exact: true })
      .waitFor();
    const childRelation = referencedBy.getByRole("button", {
      name: '明細"2026を開く',
    });
    if (screenshots)
      await japanese.screenshot({
        path: `${screenshots}-ja-referenced-by.png`,
      });
    await childRelation.press("Enter");
    await preview
      .getByRole("cell", { name: "9223372036854775807", exact: true })
      .waitFor();
    assert.equal(snapshotReads, readsBeforeNavigation);
    await table.press("ArrowUp");
    await preview.getByRole("cell", { name: "東京", exact: true }).waitFor();
    assert.equal(
      await preview.getByRole("cell", { name: "9223372036854775807" }).count(),
      0,
    );
    assert.deepEqual(readFileSync(file), original);
    assert.deepEqual(readdirSync(session.cwd), directoryBefore);

    const next = new DatabaseSync(file);
    next.exec(
      "CREATE TABLE address (city TEXT); UPDATE 取引先 SET city = '京都'",
    );
    next.close();
    const readsBeforeReload = snapshotReads;
    const reload = deferred<void>();
    blockReload = reload.promise;
    try {
      await preview.getByRole("button", { name: "再読み込み" }).press("Enter");
      const pending = preview.getByRole("button", {
        name: "コピーを読み込み中…",
      });
      await pending.waitFor();
      assert.equal(await table.getAttribute("aria-disabled"), "true");
      assert.equal(await childRelation.isDisabled(), true);
      await pending.press("Enter");
      await pending.press("Enter");
      assert.equal(snapshotReads, readsBeforeReload + 1);
    } finally {
      blockReload = undefined;
      reload.resolve();
    }
    await preview.getByRole("cell", { name: "京都", exact: true }).waitFor();
    assert.equal(await table.locator("option:checked").textContent(), "取引先");
    assert.equal(
      await preview
        .getByRole("button", { name: "再読み込み" })
        .evaluate((button) => button === document.activeElement),
      true,
    );
    await table.focus();
    await japanese.keyboard.press("Control+Alt+r");
    await preview.getByRole("cell", { name: "京都", exact: true }).waitFor();
    assert.equal(
      await table.evaluate((element) => element === document.activeElement),
      true,
    );

    await japanese.getByTitle("live.sqlite", { exact: true }).click();
    await japanese
      .getByRole("alert")
      .filter({ hasText: /補助ファイルが不要な静止コピー/ })
      .waitFor();
    assert.equal(await preview.count(), 0);
    if (screenshots)
      await japanese.screenshot({ path: `${screenshots}-ja-wal.png` });
    await japanese.getByTitle("notes.db", { exact: true }).click();
    await japanese.locator(".view-line").getByText("UTF-8 のメモ").waitFor();

    const english = await browser.newPage({
      viewport: { width: 900, height: 720 },
    });
    await open(english, "en");
    await inspectRecord(english, "en");
    const englishPreview = english.getByRole("region", {
      name: "SQLite snapshot",
    });
    await englishPreview
      .getByRole("combobox", { name: "Table", exact: true })
      .selectOption({ label: '明細"2026' });
    await englishPreview
      .getByRole("cell", { name: "青いノート / Blue notebook", exact: true })
      .waitFor();
    await englishPreview
      .getByText("Foreign keys", { exact: true })
      .press("Enter");
    const englishReferences = englishPreview.getByRole("region", {
      name: "References",
      exact: true,
    });
    await englishReferences
      .getByText("#6 part code → region", { exact: true })
      .waitFor();
    await englishReferences
      .getByText("(table missing from snapshot)", { exact: true })
      .waitFor();
    if (screenshots)
      await english.screenshot({ path: `${screenshots}-en.png` });
    const cancelled = await browser.newPage();
    await cancelled.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      const terminate = Worker.prototype.terminate;
      let pauseFirstOpen = true;
      Worker.prototype.postMessage = function (
        message: unknown,
        ...transfer: unknown[]
      ) {
        if (
          pauseFirstOpen &&
          message &&
          typeof message === "object" &&
          "kind" in message &&
          message.kind === "open"
        ) {
          pauseFirstOpen = false;
          return;
        }
        Reflect.apply(post, this, [message, ...transfer]);
      };
      Worker.prototype.terminate = function () {
        document.documentElement.dataset.snapshotTerminated = "true";
        terminate.call(this);
      };
    });
    await open(cancelled, "ja");
    const cancelledPreview = cancelled.getByRole("region", {
      name: "SQLite スナップショット",
    });
    await cancelledPreview.getByRole("button", { name: "中止" }).press("Enter");
    await cancelledPreview.getByText("読み込みを中止しました。").waitFor();
    assert.equal(
      await cancelled.locator("html").getAttribute("data-snapshot-terminated"),
      "true",
    );
    await cancelledPreview
      .getByRole("button", { name: "再読み込み" })
      .press("Enter");
    await cancelledPreview
      .getByRole("combobox", { name: "テーブル" })
      .selectOption({ label: "取引先" });
    await cancelledPreview
      .getByRole("cell", { name: "京都", exact: true })
      .waitFor();
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
} finally {
  await service.shutdown();
  service.store.db.close();
  rmSync(root, { recursive: true, force: true });
}
