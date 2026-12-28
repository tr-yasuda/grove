import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "playwright";
import { withWorktreeLock } from "../src/modules/git/serialize.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { browserSignal, waitForStep } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const operationTimeoutMs = 5_000;

const scratch = mkdtempSync(join(tmpdir(), "grove-sqlite-schema-"));
const repository = join(scratch, "repo");
const screenshots = process.env.GROVE_SQLITE_SCHEMA_SCREENSHOTS;
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});

async function finishedComparisonWorker(
  page: Page,
  compare: () => Promise<void>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  try {
    const closed = page
      .waitForEvent("worker", {
        predicate: (worker) =>
          /\/snapshot(?:Schema)?\.worker-/.test(worker.url()),
        signal,
      })
      .then((worker) =>
        worker.waitForEvent("close", { signal, timeout: operationTimeoutMs }),
      );
    const [worker] = await Promise.all([closed, compare()]);
    return worker;
  } finally {
    controller.abort();
  }
}

try {
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  function create(name: string, sql: string) {
    const database = new DatabaseSync(join(repository, name));
    try {
      database.exec(sql);
    } finally {
      database.close();
    }
  }

  const beforeSchema = `
    CREATE TABLE orders (id INTEGER PRIMARY KEY);
    CREATE TABLE retired_orders (id);
    CREATE VIEW daily_summary AS SELECT 'pending  review';
    CREATE VIRTUAL TABLE order_search USING fts4(title);
  `;
  create(
    "before.sqlite",
    beforeSchema + "INSERT INTO orders VALUES (42), (43);",
  );
  create(
    "after.sqlite",
    `CREATE TABLE orders (id INTEGER PRIMARY KEY, total INTEGER);
     CREATE TABLE audit_events (id);
     CREATE VIEW daily_summary AS SELECT 'pending review';
     CREATE VIEW "daily  summary" AS SELECT 2;
     CREATE VIEW "daily summary" AS SELECT 1;
     CREATE VIRTUAL TABLE order_search USING fts4(title, category);`,
  );
  create("same.sqlite", beforeSchema + "INSERT INTO orders VALUES (9);");
  create("daily  summary.sqlite", "CREATE TABLE double_space (id)");
  create("daily summary.sqlite", "CREATE TABLE single_space (id)");
  create("wal.sqlite", "PRAGMA journal_mode = WAL; CREATE TABLE orders (id);");
  create(
    "large-schema.sqlite",
    `CREATE VIEW large_schema AS SELECT '${"a".repeat(65_536)}';`,
  );
  const corrupt = readFileSync(join(repository, "before.sqlite"));
  corrupt[100] = 0;
  writeFileSync(join(repository, "damaged.sqlite"), corrupt);
  writeFileSync(join(repository, "notes.txt"), "work in progress\n");
  git("init", "-qb", "main");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "注文の定義を比較");
  const original = ["before.sqlite", "after.sqlite"].map((file) =>
    readFileSync(join(session.cwd, file)),
  );
  const paths = readdirSync(session.cwd);
  const browser = await launchChromium();
  const errors: string[] = [];

  async function open(page: Page, locale: "ja" | "en") {
    page.setDefaultTimeout(operationTimeoutMs);
    page.on("pageerror", (error) => errors.push(error.message));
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
            choose: async () => repository,
            terminal: async () => {},
            input: () => {},
            terminalDrained: () => {},
          },
          method,
          args,
        );
        // Playwright's callable bridge doesn't transfer ArrayBuffer values.
        return JSON.stringify(result, (_key, value: unknown) =>
          value instanceof ArrayBuffer
            ? { base64: Buffer.from(value).toString("base64") }
            : value,
        );
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("grove.locale", locale);
        window.grove = {
          async invoke(method, ...args) {
            const invoke: Window["grove"]["invoke"] = Reflect.get(
              window,
              "invoke",
            );
            if (method === "sqliteSnapshotPair") {
              const data = document.documentElement.dataset;
              data.schemaRequests = String(
                Number(data.schemaRequests ?? 0) + 1,
              );
            }
            const json = await invoke(method, ...args);
            return typeof json !== "string"
              ? undefined
              : JSON.parse(json, (_key, value: unknown) =>
                  value &&
                  typeof value === "object" &&
                  "base64" in value &&
                  typeof value.base64 === "string"
                    ? Uint8Array.from(atob(value.base64), (byte) =>
                        byte.charCodeAt(0),
                      ).buffer
                    : value,
                );
          },
          on: (listener) => {
            const refresh = () => listener(id);
            window.addEventListener("grove-test-refresh", refresh);
            return () =>
              window.removeEventListener("grove-test-refresh", refresh);
          },
        };
      },
      { id: session.id, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.getByTitle("before.sqlite", { exact: true }).click();
  }

  try {
    for (const locale of ["ja", "en"] as const) {
      const tr = (ja: string, en: string) => (locale === "ja" ? ja : en);
      const page = await browser.newPage({
        viewport:
          locale === "ja"
            ? { width: 1360, height: 840 }
            : { width: 760, height: 720 },
      });
      await open(page, locale);
      const preview = page.getByRole("region", {
        name: tr("SQLite スナップショット", "SQLite snapshot"),
      });
      const tables = preview.getByRole("combobox", {
        name: tr("テーブル", "Table"),
        exact: true,
      });
      await tables.selectOption({ label: "orders" });
      const cells = preview.getByRole("cell");
      await preview.getByRole("cell", { name: "43", exact: true }).waitFor();
      await preview
        .getByText(tr("行を絞り込む", "Filter rows"), { exact: true })
        .press("Enter");
      await preview
        .getByRole("combobox", { name: tr("型", "Value type"), exact: true })
        .selectOption("integer");
      await preview
        .getByRole("textbox", { name: tr("値", "Value"), exact: true })
        .fill("42");
      await preview
        .getByRole("button", {
          name: tr("絞り込む", "Apply filter"),
          exact: true,
        })
        .press("Enter");
      await preview
        .getByText(tr("1 行が一致しました。", "1 matching row"), {
          exact: true,
        })
        .waitFor();
      assert.deepEqual(await cells.allTextContents(), ["42"]);
      const opener = preview.getByRole("button", {
        name: tr("スキーマを比較", "Compare schemas"),
      });
      await opener.press("Enter");
      const dialog = page.getByRole("dialog", {
        name: tr("SQLite のスキーマ比較", "Compare SQLite schemas"),
      });
      const target = dialog.getByRole("combobox", {
        name: tr("比較先", "After"),
      });
      const compare = dialog.getByRole("button", {
        name: tr("比較を実行", "Compare"),
        exact: true,
      });
      assert(
        await target.evaluate((field) => field === document.activeElement),
      );
      assert.equal(
        await target.getByRole("option", { name: "notes.txt" }).count(),
        0,
      );
      for (const [label, file] of [
        [String.raw`"daily\u{20}summary.sqlite"`, "daily summary.sqlite"],
        [
          String.raw`"daily\u{20}\u{20}summary.sqlite"`,
          "daily  summary.sqlite",
        ],
      ] as const) {
        assert.equal(
          await target
            .getByRole("option", { name: label, exact: true })
            .getAttribute("value"),
          file,
        );
      }
      await target.selectOption({ label: "after.sqlite" });
      const previewWorker = page
        .workers()
        .find((worker) => worker.url().includes("/snapshot.worker-"));
      assert(previewWorker);
      const comparisonWorker = await finishedComparisonWorker(page, () =>
        compare.click(),
      );
      assert.equal(comparisonWorker.url(), previewWorker.url());
      assert.notEqual(comparisonWorker, previewWorker);
      await dialog
        .getByRole("button", {
          name: tr("変更 テーブル orders", "Changed Table orders"),
          exact: true,
        })
        .click();
      await dialog
        .getByText("CREATE TABLE orders (id INTEGER PRIMARY KEY)", {
          exact: true,
        })
        .waitFor();
      await dialog
        .getByText(
          "CREATE TABLE orders (id INTEGER PRIMARY KEY, total INTEGER)",
          { exact: true },
        )
        .waitFor();
      assert(page.workers().includes(previewWorker));
      if (screenshots) {
        await page.screenshot({ path: `${screenshots}-${locale}.png` });
      }
      if (locale === "ja") {
        await dialog
          .getByRole("button", { name: "追加 テーブル audit_events" })
          .click();
        await dialog
          .getByRole("region", { name: "比較元の定義" })
          .getByText("定義なし")
          .waitFor();
        await dialog
          .getByRole("button", { name: "削除 テーブル retired_orders" })
          .click();
        await dialog
          .getByRole("region", { name: "比較先の定義" })
          .getByText("定義なし")
          .waitFor();
        await dialog
          .getByRole("button", { name: "変更 ビュー daily_summary" })
          .click();
        const before = await dialog
          .getByRole("region", { name: "比較元の定義" })
          .locator("pre")
          .textContent();
        const after = await dialog
          .getByRole("region", { name: "比較先の定義" })
          .locator("pre")
          .textContent();
        assert.equal(
          before,
          "CREATE VIEW daily_summary AS SELECT 'pending  review'",
        );
        assert.equal(
          after,
          "CREATE VIEW daily_summary AS SELECT 'pending review'",
        );

        await dialog
          .getByRole("button", {
            name: "変更 内部テーブル order_search_content",
            exact: true,
          })
          .click();
        await dialog
          .getByRole("region", { name: "比較先の定義" })
          .getByText(/c1category/)
          .waitFor();

        for (const [label, expected] of [
          [
            String.raw`追加 ビュー "daily\u{20}summary"`,
            'CREATE VIEW "daily summary" AS SELECT 1',
          ],
          [
            String.raw`追加 ビュー "daily\u{20}\u{20}summary"`,
            'CREATE VIEW "daily  summary" AS SELECT 2',
          ],
        ] as const) {
          await dialog
            .getByRole("button", { name: label, exact: true })
            .click();
          await dialog
            .getByRole("region", { name: "比較先の定義" })
            .getByText(expected, { exact: true })
            .waitFor();
        }

        for (const [file, message] of [
          ["wal.sqlite", /比較先.*WAL/],
          ["large-schema.sqlite", /比較先.*比較の上限/],
          ["damaged.sqlite", /比較先.*スキーマを読み取れません/],
        ] as const) {
          await target.selectOption({ label: file });
          await compare.click();
          await dialog
            .getByRole("alert")
            .filter({ hasText: message })
            .waitFor();
          assert.equal(
            await dialog.getByRole("list", { name: "スキーマの差分" }).count(),
            0,
          );
        }

        const held = browserSignal(
          "作業ツリーのロック取得",
          operationTimeoutMs,
        );
        const release = deferred<void>();
        const checkpoint = withWorktreeLock(session.cwd, async () => {
          held.resolve();
          await release.promise;
        });
        try {
          await Promise.race([held.wait(), checkpoint]);
          const requests = await page.evaluate(() =>
            Number(document.documentElement.dataset.schemaRequests),
          );
          await target.selectOption({ label: "after.sqlite" });
          await compare.click();
          await page.waitForFunction(
            (count) =>
              Number(document.documentElement.dataset.schemaRequests) ===
              count + 1,
            requests,
          );
          const cancel = dialog.getByRole("button", {
            name: "中止",
            exact: true,
          });
          for (let attempt = 0; attempt < 4; attempt++) {
            await cancel.click();
            await compare.click();
          }
          await target.selectOption({ label: "same.sqlite" });
          await compare.click();
          assert.equal(
            await page.evaluate(() =>
              Number(document.documentElement.dataset.schemaRequests),
            ),
            requests + 1,
          );
          release.resolve();
          await waitForStep(
            checkpoint,
            "作業ツリーのロック解除",
            operationTimeoutMs,
          );
          await dialog
            .getByText("スキーマに差分がありません。", { exact: true })
            .waitFor();
          assert.equal(
            await page.evaluate(() =>
              Number(document.documentElement.dataset.schemaRequests),
            ),
            requests + 2,
          );
          assert.equal(
            await dialog.getByRole("button", { name: /orders/ }).count(),
            0,
          );
        } finally {
          release.resolve();
        }
        const missingTarget = join(session.cwd, "same.sqlite");
        const relocated = join(scratch, "same.sqlite");
        renameSync(missingTarget, relocated);
        try {
          service.store.point(session.id, session.base, "After");
          await page.evaluate(() =>
            window.dispatchEvent(new Event("grove-test-refresh")),
          );
          await dialog
            .getByRole("alert")
            .filter({ hasText: /same.sqlite.*ファイル一覧からなくなりました/ })
            .waitFor();
          assert.equal(await target.inputValue(), "");
          assert.equal(
            await dialog
              .getByText("スキーマに差分がありません。", { exact: true })
              .count(),
            0,
          );
        } finally {
          renameSync(relocated, missingTarget);
        }
        await page.evaluate(() => {
          const NativeWorker = window.Worker;
          window.Worker = class extends NativeWorker {
            constructor(...args: ConstructorParameters<typeof NativeWorker>) {
              super(...args);
              this.addEventListener(
                "message",
                (event: MessageEvent<unknown>) => {
                  const data = event.data;
                  if (
                    data &&
                    typeof data === "object" &&
                    "kind" in data &&
                    data.kind === "schemaCompared"
                  ) {
                    event.stopImmediatePropagation();
                    document.documentElement.dataset.schemaReplyBlocked =
                      "true";
                  }
                },
              );
            }
          };
        });
        await target.selectOption({ label: "after.sqlite" });
        const cancelledWorker = await finishedComparisonWorker(
          page,
          async () => {
            await compare.click();
            await page.waitForFunction(
              () =>
                document.documentElement.dataset.schemaReplyBlocked === "true",
            );
            await dialog
              .getByRole("button", { name: "中止", exact: true })
              .click();
          },
        );
        assert.notEqual(cancelledWorker, previewWorker);
        assert.equal(cancelledWorker.url(), previewWorker.url());
        await dialog
          .getByText("比較を中止しました。", { exact: true })
          .waitFor();
        assert(page.workers().includes(previewWorker));
      }
      await page.keyboard.press("Escape");
      assert(
        await opener.evaluate((button) => button === document.activeElement),
      );
      assert.deepEqual(await cells.allTextContents(), ["42"]);
      if (locale === "ja") {
        await tables.selectOption({ label: "retired_orders" });
        await preview.getByText("テーブル定義", { exact: true }).press("Enter");
        await preview
          .getByText("CREATE TABLE retired_orders (id)", { exact: true })
          .waitFor();
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(
      ["before.sqlite", "after.sqlite"].map((file) =>
        readFileSync(join(session.cwd, file)),
      ),
      original,
    );
    assert.deepEqual(readdirSync(session.cwd), paths);
  } finally {
    await browser.close();
  }
} finally {
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
