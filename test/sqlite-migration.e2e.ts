import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const sourcePath = "migration.sql";
const snapshotPath = "before.sqlite";
const longSnapshotPath =
  "fixtures/region-east/order-reconciliation/snapshot-before-rebuilding-order-totals.sqlite";
const screenshots = process.env.GROVE_SQLITE_MIGRATION_SCREENSHOTS;

function createDatabase(path: string, sql: string) {
  const database = new DatabaseSync(path);
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
}

function nextMigrationWorker(page: Page) {
  return page.waitForEvent("worker", (worker) =>
    /\/migration\.worker-/.test(worker.url()),
  );
}

async function holdMigrationWorkerReply(page: Page) {
  await page.evaluate(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof NativeWorker>) {
        super(...args);
        if (!String(args[0]).includes("/migration.worker-")) return;
        this.addEventListener("message", (event) => {
          const state = document.documentElement.dataset;
          if (state.holdMigrationReply !== "true") return;
          delete state.holdMigrationReply;
          event.stopImmediatePropagation();
          const receive = this.onmessage;
          window.addEventListener(
            "deliver-migration-reply",
            () => receive?.call(this, event),
            { once: true },
          );
          state.migrationReplyHeld = "true";
        });
      }
    };
  });
}

async function openEditor(
  page: Page,
  service: Service,
  session: string,
  locale: "ja" | "en",
) {
  page.setDefaultTimeout(6_000);
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      const result: unknown = await dispatchDesktopRequest(
        {
          ...service.api,
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
          choose: async () => undefined,
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        },
        method,
        args,
      );
      if (method !== "sqliteSnapshot") return result;
      assert(result && typeof result === "object" && "kind" in result);
      if (result.kind !== "sqlite") return result;
      assert("bytes" in result && result.bytes instanceof ArrayBuffer);
      return {
        kind: "sqlite",
        bytes: Buffer.from(result.bytes).toString("base64"),
      };
    },
  );
  await page.addInitScript(
    ({ session, locale }) => {
      localStorage.setItem("current", JSON.stringify(session));
      localStorage.setItem("editing", "true");
      localStorage.setItem("grove.locale", locale);
      window.grove = {
        async invoke(method, ...args) {
          const result: unknown = await window.invoke(method, ...args);
          if (
            method === "sqliteSnapshot" &&
            result &&
            typeof result === "object" &&
            "kind" in result &&
            result.kind === "sqlite" &&
            "bytes" in result &&
            typeof result.bytes === "string"
          ) {
            return {
              kind: "sqlite",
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
    { session, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.getByTitle(sourcePath, { exact: true }).click();
}

test("SQL の移行を静止コピーで試すと変更前後の定義を表示し元ファイルを保つ", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-sqlite-migration-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const repository = join(scratch, "repo");
  await mkdir(repository);

  try {
    const source = "ALTER TABLE orders ADD COLUMN total INTEGER;\n";
    await writeFile(join(repository, sourcePath), source);
    createDatabase(
      join(repository, snapshotPath),
      "CREATE TABLE orders (id INTEGER PRIMARY KEY); INSERT INTO orders VALUES (1);",
    );
    createDatabase(
      join(repository, "foreign-keys.sqlite"),
      `
      PRAGMA foreign_keys = OFF;
      CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE child (parent_id REFERENCES parent (id));
      INSERT INTO child VALUES (5);
    `,
    );
    createDatabase(
      join(repository, "wal.sqlite"),
      "PRAGMA journal_mode = WAL; CREATE TABLE orders (id);",
    );
    await mkdir(dirname(join(repository, longSnapshotPath)), {
      recursive: true,
    });
    await copyFile(
      join(repository, snapshotPath),
      join(repository, longSnapshotPath),
    );
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-qb", "main");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "初期状態");
    const session = await service.api.create(repository, "注文の移行を試す");
    await service.api.create(repository, "別の移行を開く");
    const worktree = session.cwd;
    const staticFiles = [
      snapshotPath,
      "foreign-keys.sqlite",
      "wal.sqlite",
      longSnapshotPath,
    ];
    const originals = await Promise.all(
      staticFiles.map((path) => readFile(join(worktree, path))),
    );
    const paths = (await readdir(worktree)).sort();
    const hostDatabase = `/tmp/grove-migration-host-${randomUUID()}.sqlite`;
    const hostVacuumTarget = `/tmp/grove-migration-vacuum-${randomUUID()}.sqlite`;
    const browser = await launchChromium();
    let hostDatabaseCreated = false;
    try {
      await copyFile(
        join(worktree, snapshotPath),
        hostDatabase,
        constants.COPYFILE_EXCL,
      );
      hostDatabaseCreated = true;
      for (const locale of ["en", "ja"] as const) {
        const tr = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const page = await browser.newPage({
          viewport:
            locale === "ja"
              ? { width: 1400, height: 950 }
              : { width: 760, height: 720 },
        });
        const networkRequests: string[] = [];
        const errors: string[] = [];
        page.on("request", (request) => {
          if (request.url().startsWith("https://sqlite-migration.invalid/"))
            networkRequests.push(request.url());
        });
        page.on("pageerror", (error) => errors.push(error.message));
        await openEditor(page, service, session.id, locale);
        const opener = page.getByRole("button", {
          name: tr("移行を試す", "Try migration"),
          exact: true,
        });
        const trial = page.getByRole("region", {
          name: tr("SQLite の移行を試す", "Try a SQLite migration"),
        });
        const snapshot = trial.getByRole("combobox", {
          name: tr("静止コピー", "Snapshot"),
        });
        const run = trial.getByRole("button", {
          name: tr("SQL を試す", "Try SQL"),
          exact: true,
        });
        const cancel = trial.getByRole("button", {
          name: tr("中止", "Cancel"),
          exact: true,
        });
        const comparisons = trial.getByRole("list", {
          name: tr("スキーマの差分", "Schema differences"),
        });
        const foreignKeys = trial.getByRole("region", {
          name: tr("外部キー違反", "Foreign key violations"),
        });

        async function edit(sql: string) {
          await page.locator(".monaco-editor .view-line").first().click();
          await page.keyboard.press("ControlOrMeta+a");
          await page.keyboard.insertText(sql);
          await trial.waitFor({ state: "hidden" });
        }
        async function start(sql: string, target = snapshotPath) {
          await edit(sql);
          await opener.click();
          await snapshot.selectOption(target);
          await run.click();
        }

        const emptyRun = page.getByRole("button", {
          name: tr("一時DBで実行", "Run in memory"),
          exact: true,
        });
        await emptyRun.click();
        await page.getByText(/no such table: orders/).waitFor();
        await opener.click();
        assert(await run.isDisabled());
        assert(
          await snapshot.evaluate(
            (select) => select === document.activeElement,
          ),
        );
        await snapshot.selectOption(snapshotPath);
        await Promise.all([nextMigrationWorker(page), run.press("Enter")]);
        await comparisons
          .getByRole("button", {
            name: tr("変更 テーブル orders", "Changed Table orders"),
          })
          .click();
        await trial
          .getByText("CREATE TABLE orders (id INTEGER PRIMARY KEY)", {
            exact: true,
          })
          .waitFor();
        await trial
          .getByText(
            "CREATE TABLE orders (id INTEGER PRIMARY KEY, total INTEGER)",
            { exact: true },
          )
          .waitFor();

        if (screenshots)
          await page.screenshot({ path: `${screenshots}-${locale}.png` });
        if (locale === "en") {
          await snapshot.selectOption(longSnapshotPath);
          assert.equal(await snapshot.getAttribute("title"), longSnapshotPath);
          const selectedPath = trial
            .locator("code")
            .filter({ hasText: longSnapshotPath });
          assert.equal(await selectedPath.textContent(), longSnapshotPath);
          const wrapsWithoutClipping = await selectedPath.evaluate((path) => {
            const field = path.parentElement?.getBoundingClientRect();
            if (!field) return false;
            const text = document.createRange();
            text.selectNodeContents(path);
            const lines = [...text.getClientRects()];
            return (
              lines.length > 1 &&
              lines.every(
                (line) =>
                  line.left >= field.left && line.right <= field.right + 1,
              )
            );
          });
          assert(wrapsWithoutClipping);
          if (screenshots)
            await page.screenshot({ path: `${screenshots}-en-long-path.png` });
          assert.deepEqual(errors, []);
          await page.close();
          continue;
        }

        await start(
          "ALTER TABLE orders ADD COLUMN temp_value INTEGER; INSERT INTO orders VALUES (1, 9); CREATE TABLE ignored (id);",
        );
        await trial
          .getByText("SQL の 2 文目で停止しました。", { exact: true })
          .waitFor();
        await trial
          .getByText("UNIQUE constraint failed: orders.id", { exact: true })
          .waitFor();
        await foreignKeys.getByText("未検査", { exact: true }).waitFor();
        assert.equal(await comparisons.count(), 0);

        await start("BEGIN; CREATE TABLE pending_change(id);");
        await trial
          .getByRole("alert")
          .filter({ hasText: /トランザクションが開いたまま/ })
          .waitFor();
        assert.equal(await comparisons.count(), 0);

        await start("UPDATE orders SET id = id + 1;");
        await trial
          .getByText("スキーマに差分がありません。", { exact: true })
          .waitFor();
        assert.deepEqual(await foreignKeys.locator("dd").allTextContents(), [
          "違反 0 件",
          "違反 0 件",
        ]);

        await start(
          "CREATE TABLE bad (id REFERENCES parent (missing));",
          "foreign-keys.sqlite",
        );
        await foreignKeys.getByText("違反 1 件", { exact: true }).waitFor();
        await foreignKeys.getByText(/foreign key mismatch/).waitFor();
        assert.equal(
          await foreignKeys.getByText("違反 0 件", { exact: true }).count(),
          0,
        );

        await snapshot.selectOption("wal.sqlite");
        await run.click();
        await trial.getByRole("alert").filter({ hasText: /WAL/ }).waitFor();

        await start(`ATTACH '${hostDatabase}' AS external; CREATE TABLE external.marker(id);
          DETACH external; VACUUM INTO '${hostVacuumTarget}';`);
        await trial
          .getByText("スキーマに差分がありません。", { exact: true })
          .waitFor();
        assert.deepEqual(await readFile(hostDatabase), originals[0]);
        await assert.rejects(readFile(hostVacuumTarget), { code: "ENOENT" });
        await start(
          `ATTACH '${hostDatabase}' AS external; SELECT * FROM external.marker;`,
        );
        await trial
          .getByText("no such table: external.marker", { exact: true })
          .waitFor();
        await start("SELECT fetch('https://sqlite-migration.invalid/probe');");
        await trial
          .getByText("no such function: fetch", { exact: true })
          .waitFor();
        await start(
          "ATTACH 'https://sqlite-migration.invalid/probe.sqlite' AS remote;",
        );
        await trial.getByText(/unable to open database/).waitFor();
        assert.deepEqual(networkRequests, []);

        const busy =
          "WITH RECURSIVE counter(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM counter) SELECT i FROM counter;";
        const [busyMigrationWorker] = await Promise.all([
          nextMigrationWorker(page),
          start(busy),
        ]);
        await Promise.all([
          busyMigrationWorker.waitForEvent("close", { timeout: 5_000 }),
          cancel.press("Enter"),
        ]);
        await trial
          .getByText("試行を中止しました。", { exact: true })
          .waitFor();
        assert(
          await run.evaluate((button) => button === document.activeElement),
        );

        await run.click();
        await trial
          .getByRole("alert")
          .filter({ hasText: /8秒を超え/ })
          .waitFor({ timeout: 15_000 });

        await holdMigrationWorkerReply(page);
        async function heldTrial(column: string) {
          await page.evaluate(() => {
            const state = document.documentElement.dataset;
            delete state.migrationReplyHeld;
            state.holdMigrationReply = "true";
          });
          const [migrationWorker] = await Promise.all([
            nextMigrationWorker(page),
            start(`ALTER TABLE orders ADD COLUMN ${column} INTEGER;`),
          ]);
          await page.waitForFunction(
            () =>
              document.documentElement.dataset.migrationReplyHeld === "true",
          );
          return migrationWorker;
        }
        async function deliverLateReply() {
          await page.evaluate(() =>
            window.dispatchEvent(new Event("deliver-migration-reply")),
          );
        }

        const staleSqlWorker = await heldTrial("stale");
        await Promise.all([
          staleSqlWorker.waitForEvent("close", { timeout: 5_000 }),
          edit("ALTER TABLE orders ADD COLUMN fresh INTEGER;"),
        ]);
        await deliverLateReply();
        assert.equal(await trial.count(), 0);
        await opener.click();
        await snapshot.selectOption(snapshotPath);
        await run.click();
        await trial
          .getByText(
            "CREATE TABLE orders (id INTEGER PRIMARY KEY, fresh INTEGER)",
            { exact: true },
          )
          .waitFor();
        assert.equal(await trial.getByText(/stale INTEGER/).count(), 0);

        const oldTargetWorker = await heldTrial("old_target");
        await Promise.all([
          oldTargetWorker.waitForEvent("close", { timeout: 5_000 }),
          snapshot.selectOption("foreign-keys.sqlite"),
        ]);
        await deliverLateReply();
        assert.equal(await comparisons.count(), 0);
        await run.click();
        await trial
          .getByText("no such table: orders", { exact: true })
          .waitFor();
        assert.equal(await trial.getByText(/old_target INTEGER/).count(), 0);

        const oldSessionWorker = await heldTrial("old_session");
        const sessions = page.getByRole("region", { name: "セッション一覧" });
        const otherSession = sessions.getByRole("button", {
          name: /別の移行を開く/,
        });
        await Promise.all([
          oldSessionWorker.waitForEvent("close", { timeout: 5_000 }),
          page.waitForEvent("dialog").then(async (dialog) => {
            try {
              assert.equal(dialog.type(), "confirm");
              assert.equal(
                dialog.message(),
                "未保存の変更があります。このファイルを離れますか？",
              );
            } catch (error) {
              await dialog.dismiss();
              throw error;
            }
            await dialog.accept();
          }),
          otherSession.click(),
        ]);
        assert.equal(await otherSession.getAttribute("aria-current"), "true");
        await deliverLateReply();
        assert.equal(await trial.count(), 0);
        await sessions
          .getByRole("button", { name: /注文の移行を試す/ })
          .click();
        await opener
          .or(page.getByRole("button", { name: "下書きを復元", exact: true }))
          .first()
          .waitFor();
        assert.equal(await trial.count(), 0);
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      try {
        await browser.close();
      } finally {
        if (hostDatabaseCreated) await rm(hostDatabase, { force: true });
        await rm(hostVacuumTarget, { force: true });
      }
    }
    assert.deepEqual(
      await Promise.all(
        staticFiles.map((path) => readFile(join(worktree, path))),
      ),
      originals,
    );
    assert.equal(await readFile(join(worktree, sourcePath), "utf8"), source);
    assert.deepEqual((await readdir(worktree)).sort(), paths);
  } finally {
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
