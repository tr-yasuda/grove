import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const snapshotPath = "snapshot.sqlite";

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

async function checkCancelledAndTimedOutGroup(
  page: Page,
  service: Service,
  session: string,
  snapshot: string,
) {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    const terminate = Worker.prototype.terminate;
    const held = new WeakSet<Worker>();
    let release: (() => void) | undefined;
    Worker.prototype.postMessage = function (
      message: unknown,
      ...options: unknown[]
    ) {
      const state = document.documentElement.dataset;
      if (
        state.holdGroup === "yes" &&
        message &&
        typeof message === "object" &&
        "kind" in message &&
        message.kind === "group"
      ) {
        delete state.holdGroup;
        held.add(this);
        const receive = this.onmessage;
        this.onmessage = (response) => {
          this.onmessage = receive;
          release = () => receive?.call(this, response);
          state.groupHeld = "yes";
        };
      }
      Reflect.apply(post, this, [message, ...options]);
    };
    Worker.prototype.terminate = function () {
      if (held.delete(this))
        document.documentElement.dataset.groupWorkerTerminated = "yes";
      terminate.call(this);
    };
    window.addEventListener("deliver-held-group", () => {
      release?.();
      release = undefined;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          delete document.documentElement.dataset.groupHeld;
        });
      });
    });
  });

  await openSnapshot(page, service, session, "en");
  const preview = page.getByRole("region", { name: "SQLite snapshot" });
  const open = preview.getByRole("button", {
    name: "Group column",
    exact: true,
  });
  const dialog = page.getByRole("dialog", { name: "Group column" });
  const picker = dialog.getByRole("combobox", { name: "Column", exact: true });
  const run = dialog.getByRole("button", { name: "Group values", exact: true });
  const held = page.locator("html[data-group-held]");
  const terminated = page.locator("html[data-group-worker-terminated]");
  const openGroup = async () => {
    await open.press("Enter");
    await picker.selectOption({ label: "state" });
  };
  const hold = async () => {
    await page.evaluate(() => {
      document.documentElement.dataset.holdGroup = "yes";
      delete document.documentElement.dataset.groupWorkerTerminated;
    });
    await run.press("Enter");
    await held.waitFor();
    await dialog.getByText("Reading snapshot…", { exact: true }).waitFor();
  };
  const release = async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event("deliver-held-group")),
    );
    await held.waitFor({ state: "detached" });
  };

  await openGroup();
  await hold();
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await terminated.waitFor();
  assert(await open.evaluate((button) => button === document.activeElement));
  await preview
    .getByRole("region", { name: "Table rows" })
    .getByRole("cell", { name: "done", exact: true })
    .first()
    .waitFor();

  const replacement = new DatabaseSync(snapshot);
  try {
    replacement.exec("UPDATE orders SET state = 'changed copy' WHERE id = 1");
  } finally {
    replacement.close();
  }
  await preview
    .getByRole("button", { name: "Reload snapshot", exact: true })
    .press("Enter");
  await preview
    .getByRole("cell", { name: "changed copy", exact: true })
    .waitFor();
  await openGroup();
  await run.press("Enter");
  await dialog.getByRole("cell", { name: /^changed copy/u }).waitFor();
  await release();
  assert.equal(
    await dialog.getByRole("cell", { name: /^changed copy/u }).count(),
    1,
  );

  await hold();
  await dialog
    .getByRole("alert")
    .filter({ hasText: "Reading groups took too long." })
    .waitFor({ timeout: 11_000 });
  await terminated.waitFor();
  await release();
  assert.equal(await dialog.getByRole("table").count(), 0);
  const retry = dialog.getByRole("button", { name: "Try again" });
  assert(await retry.evaluate((button) => button === document.activeElement));
  await page.keyboard.press("Enter");
  await picker.waitFor();
  assert(await picker.evaluate((select) => select === document.activeElement));
  assert.equal(await picker.locator("option:checked").textContent(), "state");
  await run.press("Enter");
  await dialog.getByRole("cell", { name: /^changed copy/u }).waitFor();
}

test("絞り込んだ SQLite の全行を集計し、一致行をめくって元の表へ戻る", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-sqlite-groups-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repository");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    const fixture = new DatabaseSync(join(repository, snapshotPath));
    try {
      const extra = Array.from({ length: 23 }, (_, index) => `col${index + 1}`);
      fixture.exec(`
        CREATE TABLE orders(id INTEGER PRIMARY KEY, state, ${extra.join(", ")}, "担当");
        WITH RECURSIVE numbers(id) AS (
          VALUES(1) UNION ALL SELECT id + 1 FROM numbers WHERE id < 406
        )
        INSERT INTO orders(id, state, "担当") SELECT id,
          CASE WHEN id = 406 THEN 'pending' ELSE 'done' END,
          CASE WHEN id <= 204 THEN '東京' WHEN id = 405 THEN NULL ELSE id END
        FROM numbers;
        UPDATE orders SET col1 = zeroblob(1048577) WHERE id = 1;
      `);
    } finally {
      fixture.close();
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(repository, "列の集計");
    const snapshot = join(session.cwd, snapshotPath);
    const original = await readFile(snapshot);
    const browser = await launchChromium();
    try {
      const errors: string[] = [];
      for (const locale of ["en", "ja"] as const) {
        const label = (ja: string, en: string) => (locale === "ja" ? ja : en);
        const page = await browser.newPage({
          viewport: { width: 690, height: 760 },
        });
        page.setDefaultTimeout(5_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await openSnapshot(page, service, session.id, locale);
        const preview = page.getByRole("region", {
          name: label("SQLite スナップショット", "SQLite snapshot"),
        });
        const rows = preview.getByRole("region", {
          name: label("テーブルの行", "Table rows"),
        });
        await preview
          .getByText(label("行を絞り込む", "Filter rows"), { exact: true })
          .press("Enter");
        await preview
          .getByRole("combobox", {
            name: label("列", "Column"),
            exact: true,
          })
          .selectOption({ label: "state" });
        const filter = preview.getByRole("textbox", {
          name: label("値", "Value"),
          exact: true,
        });
        await filter.fill("pending");
        await preview
          .getByRole("button", {
            name: label("絞り込む", "Apply filter"),
            exact: true,
          })
          .press("Enter");
        await rows.getByRole("cell", { name: "406", exact: true }).waitFor();

        const openGroups = preview.getByRole("button", {
          name: label("列を集計", "Group column"),
          exact: true,
        });
        await openGroups.press("Enter");
        const dialog = page.getByRole("dialog", {
          name: label("列を集計", "Group column"),
        });
        await dialog
          .getByRole("combobox", {
            name: label("列", "Column"),
            exact: true,
          })
          .selectOption({ label: "担当" });
        await dialog
          .getByRole("button", {
            name: label("集計する", "Group values"),
            exact: true,
          })
          .press("Enter");
        await dialog
          .getByText(label("全406行 · NULL 1行", "406 total rows · 1 NULL"), {
            exact: true,
          })
          .waitFor();
        const group = dialog.getByRole("row").filter({
          has: page.getByRole("cell", { name: /^東京/u }),
        });
        const openRows = group.getByRole("button", {
          name: label("行を開く", "Show rows"),
          exact: true,
        });
        const screenshot = process.env.GROVE_SQLITE_GROUP_SCREENSHOTS;
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-groups-${locale}.png` });
        await openRows.press("Enter");
        const heading = dialog.getByRole("heading", {
          name: /#1 · TEXT · .*東京/u,
        });
        await heading.waitFor();
        assert(
          await heading.evaluate(
            (element) =>
              element.clientHeight >=
              Math.round(parseFloat(getComputedStyle(element).lineHeight)),
          ),
        );
        const matchingRows = dialog.getByRole("region", {
          name: label("テーブルの行", "Table rows"),
        });
        await matchingRows
          .getByRole("columnheader", { name: "担当", exact: true })
          .waitFor();
        assert.equal(
          await matchingRows.getByRole("columnheader").first().textContent(),
          "担当",
        );
        assert.equal(
          await matchingRows
            .getByRole("cell", { name: "東京", exact: true })
            .count(),
          100,
        );
        const next = dialog.getByRole("button", {
          name: label("次へ", "Next"),
          exact: true,
        });
        const previous = dialog.getByRole("button", {
          name: label("前へ", "Previous"),
          exact: true,
        });
        await matchingRows.evaluate((rows) => {
          rows.scrollTop = rows.scrollHeight;
        });
        assert(await matchingRows.evaluate((rows) => rows.scrollTop > 0));
        await next.press("Enter");
        await matchingRows
          .getByRole("cell", { name: "104", exact: true })
          .waitFor();
        assert.equal(
          await matchingRows
            .getByRole("cell", { name: "東京", exact: true })
            .count(),
          100,
        );
        assert.equal(await matchingRows.evaluate((rows) => rows.scrollTop), 0);
        assert(
          await next.evaluate((button) => button === document.activeElement),
        );
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-rows-${locale}.png` });
        await dialog
          .getByRole("button", { name: label("末尾", "Last"), exact: true })
          .press("Enter");
        await matchingRows
          .getByRole("cell", { name: "204", exact: true })
          .waitFor();
        assert.equal(
          await matchingRows
            .getByRole("cell", { name: "東京", exact: true })
            .count(),
          4,
        );
        await dialog
          .getByRole("button", { name: label("先頭", "First"), exact: true })
          .press("Enter");
        await matchingRows
          .getByRole("cell", { name: "100", exact: true })
          .waitFor();
        await dialog
          .getByRole("button", {
            name: label("集計に戻る", "Back to groups"),
            exact: true,
          })
          .press("Enter");
        assert(
          await openRows.evaluate(
            (button) => button === document.activeElement,
          ),
        );
        const openBytes = group.getByRole("button", {
          name: label("バイト列を表示", "Show bytes"),
          exact: true,
        });
        await openBytes.press("Enter");
        await dialog.getByText("E6 9D B1 E4 BA AC", { exact: true }).waitFor();
        await dialog
          .getByRole("button", {
            name: label("集計に戻る", "Back to groups"),
            exact: true,
          })
          .press("Enter");
        assert(
          await openBytes.evaluate(
            (button) => button === document.activeElement,
          ),
        );
        const counts = dialog.getByRole("table", {
          name: label("値別の件数", "Counts by value"),
        });
        await counts.evaluate((table) => {
          const view = table.parentElement!;
          view.scrollTop = view.scrollHeight;
        });
        assert(
          await counts.evaluate((table) => table.parentElement!.scrollTop > 0),
        );
        await next.press("Enter");
        await dialog
          .getByText(label("101–200件目の値", "Values 101–200"), {
            exact: true,
          })
          .waitFor();
        assert.equal(
          await counts.evaluate((table) => table.parentElement?.scrollTop),
          0,
        );
        await previous.press("Enter");
        await openRows.waitFor();
        await dialog
          .getByRole("combobox", { name: label("列", "Column"), exact: true })
          .selectOption({ label: "col1" });
        await dialog
          .getByRole("button", {
            name: label("集計する", "Group values"),
            exact: true,
          })
          .press("Enter");
        await dialog
          .getByRole("button", {
            name: label("バイト列を表示", "Show bytes"),
            exact: true,
          })
          .press("Enter");
        const last = dialog.getByRole("button", {
          name: label("末尾", "Last"),
          exact: true,
        });
        await last.press("Enter");
        await dialog
          .getByText(
            label(
              "1048577–1048577バイト目 / 1048577バイト",
              "Bytes 1048577–1048577 of 1048577",
            ),
            { exact: true },
          )
          .waitFor();
        assert(
          await last.evaluate((button) => button === document.activeElement),
        );
        if (screenshot)
          await page.screenshot({ path: `${screenshot}-tail-${locale}.png` });
        await dialog
          .getByRole("button", { name: label("先頭", "First"), exact: true })
          .press("Enter");
        await dialog
          .getByText(
            label("1–256バイト目 / 1048577バイト", "Bytes 1–256 of 1048577"),
            { exact: true },
          )
          .waitFor();
        await dialog
          .getByRole("button", {
            name: label("表に戻る", "Back to table"),
            exact: true,
          })
          .press("Enter");
        assert(
          await openGroups.evaluate(
            (button) => button === document.activeElement,
          ),
        );
        assert.equal(await filter.inputValue(), "pending");
        assert.equal(
          await rows.getByRole("cell", { name: "406", exact: true }).count(),
          1,
        );
        assert.equal(await rows.getByRole("row").count(), 2);
        assert.deepEqual(await readFile(snapshot), original);
        await page.close();
      }
      const pending = await browser.newPage();
      pending.on("pageerror", (error) => errors.push(error.message));
      await checkCancelledAndTimedOutGroup(
        pending,
        service,
        session.id,
        snapshot,
      );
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
