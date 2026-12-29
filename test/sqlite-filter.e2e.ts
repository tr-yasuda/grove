import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const snapshotPath = "snapshot.sqlite";
const tableName = '注文"履歴';
const columnName = '品"名';
const wanted = "Grove's Notebook";

async function openSnapshot(
  page: Page,
  service: Service,
  session: string,
  locale: "ja" | "en",
) {
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, method), method);
      const operation: unknown = Reflect.get(service.api, method);
      assert(typeof operation === "function", method);
      if (method !== "sqliteSnapshot")
        return Reflect.apply(operation, service.api, args);
      const [id, path] = args;
      assert(typeof id === "string" && typeof path === "string");
      const result = await service.api.sqliteSnapshot(id, path);
      return result.kind === "sqlite"
        ? { ...result, bytes: Buffer.from(result.bytes).toString("base64") }
        : result;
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
    { id: session, language: locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.getByTitle(snapshotPath, { exact: true }).click();
}

async function checkPendingFilter(
  page: Page,
  service: Service,
  session: string,
  snapshot: string,
) {
  page.setDefaultTimeout(8_000);
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage;
    const terminate = Worker.prototype.terminate;
    const heldWorkers = new WeakSet<Worker>();
    let deliver: (() => void) | undefined;
    Worker.prototype.postMessage = function (
      message: unknown,
      ...options: unknown[]
    ) {
      const state = document.documentElement.dataset;
      if (
        state.holdFilterReply === "true" &&
        message &&
        typeof message === "object" &&
        "kind" in message &&
        message.kind === "filter" &&
        "filter" in message &&
        message.filter
      ) {
        delete state.holdFilterReply;
        heldWorkers.add(this);
        const receive = this.onmessage;
        this.onmessage = (reply) => {
          this.onmessage = receive;
          deliver = () => receive?.call(this, reply);
          state.filterReplyHeld = "true";
        };
      }
      Reflect.apply(postMessage, this, [message, ...options]);
    };
    Worker.prototype.terminate = function () {
      if (heldWorkers.delete(this))
        document.documentElement.dataset.filterWorkerTerminated = "true";
      terminate.call(this);
    };
    window.addEventListener("release-filter-reply", () => {
      deliver?.();
      deliver = undefined;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          delete document.documentElement.dataset.filterReplyHeld;
        });
      });
    });
  });

  await openSnapshot(page, service, session, "ja");
  const preview = page.getByRole("region", { name: "SQLite スナップショット" });
  const tables = preview.getByRole("combobox", {
    name: "テーブル",
    exact: true,
  });
  const rows = preview.getByRole("region", { name: "テーブルの行" });
  const heldReply = page.locator("html[data-filter-reply-held]");
  const resume = async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event("release-filter-reply")),
    );
    await heldReply.waitFor({ state: "detached" });
  };
  const hold = async () => {
    await preview.getByText("行を絞り込む", { exact: true }).press("Enter");
    await preview
      .getByRole("combobox", { name: "列", exact: true })
      .selectOption({ label: columnName });
    await preview
      .getByRole("textbox", { name: "値", exact: true })
      .fill(wanted);
    await page.evaluate(() => {
      document.documentElement.dataset.holdFilterReply = "true";
      delete document.documentElement.dataset.filterWorkerTerminated;
    });
    await preview
      .getByRole("button", { name: "絞り込む", exact: true })
      .press("Enter");
    await heldReply.waitFor();
    await preview.getByText("絞り込み中…", { exact: true }).waitFor();
    assert.equal(await rows.count(), 0);
    assert.equal(
      await preview.getByText("行の実行計画", { exact: true }).count(),
      0,
    );
  };
  const terminated = () =>
    page.locator("html[data-filter-worker-terminated]").waitFor();

  await tables.selectOption({ label: tableName });
  await rows.getByRole("cell", { name: "100", exact: true }).waitFor();
  await hold();
  await tables.selectOption({ label: "states" });
  await rows.getByRole("cell", { name: "wrong case", exact: true }).waitFor();
  await terminated();
  await tables.selectOption({ label: tableName });
  await rows.getByRole("cell", { name: "100", exact: true }).waitFor();
  await resume();
  assert.equal(
    await rows.getByRole("cell", { name: wanted, exact: true }).count(),
    0,
  );

  await hold();
  const replacement = new DatabaseSync(snapshot);
  try {
    replacement.exec(
      `UPDATE "注文""履歴" SET "品""名" = 'Reloaded order' WHERE id = 1`,
    );
  } finally {
    replacement.close();
  }
  const reloaded = await readFile(snapshot);
  await tables.focus();
  await page.keyboard.press("Control+Alt+r");
  await rows
    .getByRole("cell", { name: "Reloaded order", exact: true })
    .waitFor();
  await terminated();
  await resume();
  await rows
    .getByRole("cell", { name: "Reloaded order", exact: true })
    .waitFor();
  assert.equal(
    await rows.getByRole("cell", { name: wanted, exact: true }).count(),
    0,
  );

  await hold();
  await preview
    .getByRole("button", { name: "中止", exact: true })
    .press("Enter");
  await preview
    .getByText("絞り込みを中止しました。", { exact: true })
    .waitFor();
  await terminated();
  await resume();
  await preview
    .getByRole("button", { name: "再読み込み", exact: true })
    .press("Enter");
  await tables.selectOption({ label: tableName });
  await rows
    .getByRole("cell", { name: "Reloaded order", exact: true })
    .waitFor();

  await hold();
  await preview
    .getByRole("alert")
    .filter({ hasText: "絞り込みが時間内に終わりませんでした。" })
    .waitFor({ timeout: 12_000 });
  await terminated();
  await resume();
  assert.equal(await rows.count(), 0);
  assert.deepEqual(await readFile(snapshot), reloaded);
}

test("SQLite の静止コピーで先頭100行より後も列値で絞り込み、解除する", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-sqlite-filter-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repository");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    const fixture = new DatabaseSync(join(repository, snapshotPath));
    try {
      fixture.exec(`
        CREATE TABLE states (label TEXT PRIMARY KEY);
        INSERT INTO states VALUES ('done'), ('pending'), ('wrong case');
        CREATE TABLE "注文""履歴" (
          id INTEGER PRIMARY KEY, "品""名" TEXT COLLATE NOCASE, state REFERENCES states
        );
        CREATE INDEX "orders\nby_product" ON "注文""履歴"(+"品""名" COLLATE BINARY);
        CREATE TABLE "型の照合" (id INTEGER PRIMARY KEY, value);
        INSERT INTO "型の照合" VALUES
          (1, 9223372036854775807), (2, 9223372036854775806),
          (3, '9223372036854775807'), (4, NULL), (5, 'NULL'), (6, 3.0),
          (7, 'first' || char(13, 10) || 'second'),
          (8, 'first' || char(10) || 'second'),
          (9, CAST(x'FF' AS TEXT)), (10, char(65533));
        CREATE TABLE "引用された列" (id INTEGER PRIMARY KEY, "" TEXT, """""" TEXT);
        INSERT INTO "引用された列" VALUES (1, 'marker', 'other'), (2, 'other', 'marker');

        WITH RECURSIVE numbers(id) AS (
          VALUES(1) UNION ALL SELECT id + 1 FROM numbers WHERE id < 100
        )
        INSERT INTO "注文""履歴" SELECT id, 'Old order', 'done' FROM numbers;
        INSERT INTO "注文""履歴" VALUES
          (101, 'Grove''s Notebook', 'pending'),
          (102, 'grove''s notebook', 'wrong case'),
          (103, 'Old order', 'done'),
          (104, '赤いノート', 'pending');
      `);
    } finally {
      fixture.close();
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "注文の静止コピー");
    const snapshot = join(session.cwd, snapshotPath);
    const original = await readFile(snapshot);
    const originalFiles = await readdir(session.cwd);
    const browser = await launchChromium();
    try {
      const errors: string[] = [];
      for (const locale of ["en", "ja"] as const) {
        const japanese = locale === "ja";
        const label = (ja: string, en: string) => (japanese ? ja : en);
        const page = await browser.newPage({
          viewport: { width: japanese ? 1440 : 940, height: 860 },
        });
        page.setDefaultTimeout(8_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await openSnapshot(page, service, session.id, locale);
        const preview = page.getByRole("region", {
          name: label("SQLite スナップショット", "SQLite snapshot"),
        });
        const tables = preview.getByRole("combobox", {
          name: label("テーブル", "Table"),
          exact: true,
        });
        await tables.selectOption({ label: tableName });
        const rows = preview.getByRole("region", {
          name: label("テーブルの行", "Table rows"),
        });
        await rows.getByRole("cell", { name: "100", exact: true }).waitFor();
        assert.equal(await rows.getByRole("cell", { name: wanted }).count(), 0);
        await preview
          .getByText(label("行を絞り込む", "Filter rows"), { exact: true })
          .press("Enter");
        const columns = preview.getByRole("combobox", {
          name: label("列", "Column"),
          exact: true,
        });
        const value = preview.getByRole("textbox", {
          name: label("値", "Value"),
          exact: true,
        });
        const apply = preview.getByRole("button", {
          name: label("絞り込む", "Apply filter"),
          exact: true,
        });
        await columns.selectOption({ label: columnName });
        await value.fill(wanted);
        await apply.press("Enter");
        await rows.getByRole("cell", { name: wanted, exact: true }).waitFor();
        assert.deepEqual(await rows.getByRole("cell").allTextContents(), [
          "101",
          wanted,
          "pending",
        ]);
        const screenshot = process.env.GROVE_SQLITE_FILTER_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-${locale}.png` });
        const plan = preview.getByText(
          label("行の実行計画", "Row query plan"),
          { exact: true },
        );
        await plan.press("Enter");
        const searchStep = preview.getByText(
          /SEARCH snapshot_row USING INDEX orders/,
        );
        await searchStep.waitFor();
        assert((await searchStep.innerText()).includes("orders\\nby_product"));
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-plan-${locale}.png` });
        await plan.press("Enter");
        const clear = preview.getByRole("button", {
          name: label("解除", "Clear filter"),
          exact: true,
        });
        await clear.press("Enter");
        await rows.getByRole("cell", { name: "100", exact: true }).waitFor();
        assert.equal(await rows.getByRole("cell", { name: wanted }).count(), 0);
        assert.equal(
          await clear.evaluate((button) => button === document.activeElement),
          true,
        );

        await plan.press("Enter");
        await preview.getByText("SCAN snapshot_row", { exact: true }).waitFor();
        assert.equal(await searchStep.count(), 0);
        await plan.press("Enter");

        if (japanese) {
          await columns.selectOption({ label: columnName });
          await value.fill("Old order");
          await apply.press("Enter");
          await preview
            .getByText("100 行を表示中。続く一致行は省略しています。", {
              exact: true,
            })
            .waitFor();
          await value.fill("No entry");
          await apply.press("Enter");
          await preview
            .getByText("一致する行がありません。", { exact: true })
            .waitFor();
          assert.equal(await rows.getByRole("cell").count(), 0);

          await value.fill("");
          await value.focus();
          const input = await page.context().newCDPSession(page);
          await input.send("Input.imeSetComposition", {
            text: "あかいのーと",
            selectionStart: 6,
            selectionEnd: 6,
          });
          await input.send("Input.insertText", { text: "赤いノート" });
          await input.detach();
          assert.equal(await value.inputValue(), "赤いノート");
          await apply.press("Enter");
          await rows.getByRole("cell", { name: "104", exact: true }).waitFor();

          await preview.getByText("外部キー", { exact: true }).press("Enter");
          await preview
            .getByRole("button", { name: "statesを開く", exact: true })
            .press("Enter");
          await rows.getByRole("cell", { name: "done", exact: true }).waitFor();
          await rows
            .getByRole("cell", { name: "wrong case", exact: true })
            .waitFor();
          assert.equal(
            await tables.evaluate(
              (select) => select === document.activeElement,
            ),
            true,
          );
          await tables.selectOption({ label: tableName });
          await rows.getByRole("cell", { name: "100", exact: true }).waitFor();
          assert.equal(
            await rows.getByRole("cell", { name: "104", exact: true }).count(),
            0,
          );

          await tables.selectOption({ label: "型の照合" });
          await rows
            .getByRole("cell", { name: "9223372036854775806", exact: true })
            .waitFor();
          await rows
            .getByRole("cell", { name: "不正な符号化の文字列", exact: true })
            .waitFor();
          assert.equal(
            await rows.getByRole("cell", { name: "�", exact: true }).count(),
            1,
          );
          await preview
            .getByText("行を絞り込む", { exact: true })
            .press("Enter");
          await columns.selectOption({ label: "value" });
          const types = preview.getByRole("combobox", {
            name: "型",
            exact: true,
          });
          assert.equal(
            await types
              .getByRole("option", { name: "BLOB（未対応）" })
              .isDisabled(),
            true,
          );
          for (const [type, entry, id, display] of [
            ["integer", "9223372036854775807", "1", "9223372036854775807"],
            ["text", "9223372036854775807", "3", "9223372036854775807"],
            ["null", "", "4", "NULL"],
            ["text", "NULL", "5", "NULL"],
            ["real", "3", "6", "3"],
          ] as const) {
            await types.selectOption(type);
            if (type === "null") assert.equal(await value.count(), 0);
            else await value.fill(entry);
            await apply.press("Enter");
            await rows.getByRole("cell", { name: id, exact: true }).waitFor();
            assert.deepEqual(await rows.getByRole("cell").allTextContents(), [
              id,
              display,
            ]);
          }
          await types.selectOption("integer");
          await value.fill("9223372036854775808");
          await apply.press("Enter");
          await preview
            .getByRole("alert")
            .filter({ hasText: /64 ビット/ })
            .waitFor();
          assert.deepEqual(await rows.getByRole("cell").allTextContents(), [
            "6",
            "3",
          ]);
          await types.selectOption("text");
          const crlf = "first\r\nsecond";
          await value.fill(crlf);
          assert.equal(await value.inputValue(), "first\nsecond");
          await apply.press("Enter");
          await preview
            .getByRole("alert")
            .filter({ hasText: /JSON 文字列/ })
            .waitFor();
          assert.deepEqual(await rows.getByRole("cell").allTextContents(), [
            "6",
            "3",
          ]);
          await preview
            .getByRole("checkbox", { name: "JSON 文字列", exact: true })
            .check();
          await value.fill(JSON.stringify(crlf));
          await apply.press("Enter");
          await rows.getByRole("cell", { name: "7", exact: true }).waitFor();
          assert.deepEqual(await rows.getByRole("cell").allTextContents(), [
            "7",
            crlf,
          ]);
          await preview
            .getByText(`value = 文字列 (TEXT) ${JSON.stringify(crlf)}`, {
              exact: true,
            })
            .waitFor();

          if (screenshot)
            await page.screenshot({ path: `${screenshot}-ja-crlf.png` });

          const lf = "first\nsecond";
          await value.fill(JSON.stringify(lf));
          await apply.press("Enter");
          await rows.getByRole("cell", { name: "8", exact: true }).waitFor();
          assert.deepEqual(await rows.getByRole("cell").allTextContents(), [
            "8",
            lf,
          ]);

          await preview
            .getByRole("checkbox", { name: "JSON 文字列", exact: true })
            .uncheck();
          await value.fill("�");
          await apply.press("Enter");
          await rows.getByRole("cell", { name: "10", exact: true }).waitFor();
          assert.deepEqual(await rows.getByRole("cell").allTextContents(), [
            "10",
            "�",
          ]);

          await tables.selectOption({ label: "引用された列" });
          try {
            await rows
              .getByRole("cell", { name: "marker", exact: true })
              .first()
              .waitFor();
            assert.deepEqual(
              await rows.getByRole("columnheader").allTextContents(),
              ["id", '""', '#3 ""'],
            );
          } finally {
            if (screenshot)
              await page.screenshot({ path: `${screenshot}-ja-quoted.png` });
          }
          await preview
            .getByText("行を絞り込む", { exact: true })
            .press("Enter");
          for (const [column, id] of [
            ['""', "1"],
            ['#3 ""', "2"],
          ] as const) {
            await columns.selectOption({ label: column });
            await value.fill("marker");
            await apply.press("Enter");
            await rows.getByRole("cell", { name: id, exact: true }).waitFor();
            assert.equal(await rows.getByRole("row").count(), 2);
            await preview
              .getByText(`${column} = 文字列 (TEXT) "marker"`, { exact: true })
              .waitFor();
          }
        }
        await page.close();
      }
      assert.deepEqual(await readFile(snapshot), original);
      assert.deepEqual(await readdir(session.cwd), originalFiles);
      const pending = await browser.newPage();
      pending.on("pageerror", (error) => errors.push(error.message));
      await checkPendingFilter(pending, service, session.id, snapshot);
      await pending.close();
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  } finally {
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
