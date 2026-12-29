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
const east = `${"a".repeat(109)}east${"z".repeat(46)}`;
const west = `${"a".repeat(109)}west${"z".repeat(46)}`;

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

async function holdNextParentReply(page: Page) {
  await page.evaluate(() => {
    const post = Worker.prototype.postMessage;
    const terminate = Worker.prototype.terminate;
    const held = new WeakSet<Worker>();
    let deliver: (() => void) | undefined;
    const flags = document.documentElement.dataset;
    Worker.prototype.postMessage = function (
      message: unknown,
      ...options: unknown[]
    ) {
      if (
        flags.holdParent === "true" &&
        message &&
        typeof message === "object" &&
        "kind" in message &&
        message.kind === "findParentRow"
      ) {
        delete flags.holdParent;
        held.add(this);
        const receive = this.onmessage;
        this.onmessage = (reply) => {
          deliver = () => receive?.call(this, reply);
          flags.parentReplyHeld = "true";
        };
      }
      Reflect.apply(post, this, [message, ...options]);
    };
    Worker.prototype.terminate = function () {
      if (held.delete(this)) flags.parentLookupTerminated = "true";
      terminate.call(this);
    };
    window.addEventListener("release-parent", () => {
      deliver?.();
      deliver = undefined;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          delete flags.parentReplyHeld;
        });
      });
    });
    flags.holdParent = "true";
  });
}

async function checkForeignKeyChoiceAndCancel(
  page: Page,
  screenshot: string | undefined,
) {
  const preview = page.getByRole("region", { name: "SQLite snapshot" });
  await preview
    .getByRole("combobox", { name: "Table", exact: true })
    .selectOption({ label: "shipments" });
  await preview.getByText("Filter rows", { exact: true }).press("Enter");
  await preview
    .getByRole("combobox", { name: "Column", exact: true })
    .selectOption({ label: "state" });
  const value = preview.getByRole("textbox", { name: "Value", exact: true });
  await value.fill("Waiting");
  await preview.getByRole("button", { name: "Apply filter" }).press("Enter");
  await preview.getByText("66 matching rows", { exact: true }).waitFor();
  await value.fill("Next search");
  const rows = preview.getByRole("region", { name: "Table rows" });
  const child = rows.getByRole("row").filter({
    has: page.getByRole("cell", { name: "66", exact: true }),
  });
  const opener = child.getByRole("button", { name: "Referenced row" });
  await opener.scrollIntoViewIfNeeded();
  await opener.focus();
  const scrollTop = await rows.evaluate((element) => element.scrollTop);
  assert(scrollTop > 0);
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Referenced row" });
  const key = dialog.getByRole("combobox", { name: "Foreign key" });
  assert(await key.evaluate((field) => field === document.activeElement));
  await key.selectOption({ label: "parents (buyer → code)" });
  await dialog.getByRole("cell", { name: "Exact parent" }).waitFor();
  assert.deepEqual(await dialog.getByRole("cell").allTextContents(), [
    "1",
    "Exact parent",
  ]);
  if (screenshot) await page.screenshot({ path: `${screenshot}-en.png` });
  const plan = dialog.getByText("Row query plan", { exact: true });
  await plan.press("Enter");
  await dialog
    .locator("code")
    .filter({ hasText: /SEARCH parent_row/ })
    .first()
    .waitFor();
  if (screenshot) await page.screenshot({ path: `${screenshot}-en-plan.png` });
  await plan.press("Enter");
  await key.selectOption({ label: "folders (folder → id)" });
  await dialog.getByRole("cell", { name: "Shipping folder" }).waitFor();
  assert.deepEqual(await dialog.getByRole("cell").allTextContents(), [
    "31",
    "Shipping folder",
  ]);
  await dialog.getByRole("button", { name: "Back to child row" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert(await opener.evaluate((button) => button === document.activeElement));
  assert.equal(await rows.evaluate((element) => element.scrollTop), scrollTop);
  assert.equal(await value.inputValue(), "Next search");
  await preview.getByText('state = TEXT "Waiting"', { exact: true }).waitFor();

  const previewWorker = page
    .workers()
    .find((worker) => worker.url().includes("snapshot.worker-"));
  assert(previewWorker);
  await holdNextParentReply(page);
  await opener.press("Enter");
  const heldReply = page.locator("html[data-parent-reply-held]");
  await heldReply.waitFor();
  await dialog
    .getByText("Looking up the parent row…", { exact: true })
    .waitFor();
  if (screenshot)
    await page.screenshot({ path: `${screenshot}-en-pending.png` });
  await dialog
    .getByRole("button", { name: "Cancel", exact: true })
    .press("Enter");
  await page.locator("html[data-parent-lookup-terminated]").waitFor();
  await dialog.waitFor({ state: "hidden" });
  await page.evaluate(() => window.dispatchEvent(new Event("release-parent")));
  await heldReply.waitFor({ state: "detached" });
  assert.equal(await dialog.count(), 0);
  assert(page.workers().includes(previewWorker));
  assert(await opener.evaluate((button) => button === document.activeElement));
  assert.equal(await rows.evaluate((element) => element.scrollTop), scrollTop);
  assert.equal(await value.inputValue(), "Next search");
  if (screenshot)
    await page.screenshot({ path: `${screenshot}-en-returned.png` });

  await preview
    .getByRole("combobox", { name: "Table", exact: true })
    .selectOption({ label: "notes" });
  await rows
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "No folder", exact: true }) })
    .getByRole("button", { name: "Referenced row" })
    .press("Enter");
  await dialog
    .getByText("The foreign key contains NULL.", { exact: true })
    .waitFor();
  assert.equal(await dialog.getByRole("cell").count(), 0);
  await dialog
    .getByRole("button", { name: "Back to child row" })
    .press("Enter");
  await dialog.waitFor({ state: "hidden" });

  await preview
    .getByRole("combobox", { name: "Table", exact: true })
    .selectOption({ label: "many_keys" });
  await rows
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: "Many references", exact: true }),
    })
    .getByRole("button", { name: "Referenced row" })
    .press("Enter");
  assert.equal(
    await dialog
      .getByRole("combobox", { name: "Foreign key" })
      .getByRole("option")
      .count(),
    32,
  );
  await dialog
    .getByText("Showing 32 foreign keys. More keys are omitted.", {
      exact: true,
    })
    .waitFor();
  await dialog
    .getByText("The foreign key contains NULL.", { exact: true })
    .waitFor();
  await dialog
    .getByRole("button", { name: "Back to child row" })
    .press("Enter");
  await dialog.waitFor({ state: "hidden" });

  await preview
    .getByRole("combobox", { name: "Table", exact: true })
    .selectOption({ label: "long_choice" });
  await rows
    .getByRole("row")
    .filter({
      has: page.getByRole("cell", { name: "Long names", exact: true }),
    })
    .getByRole("button", { name: "Referenced row" })
    .press("Enter");
  await key.waitFor();
  const labels = await key.getByRole("option").allTextContents();
  for (const [side, parent] of [
    ["east", "East warehouse"],
    ["west", "West warehouse"],
  ]) {
    const matching = labels.filter((label) =>
      label.slice(0, 32).includes(side),
    );
    assert.equal(matching.length, 1);
    await key.selectOption({ label: matching[0] });
    await dialog.getByRole("cell", { name: parent, exact: true }).waitFor();
  }
  if (screenshot) await page.screenshot({ path: `${screenshot}-en-names.png` });
}

test("絞り込んだ子行から外部キーの親行を開き、子の表示とフォーカスに戻る", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-sqlite-related-"));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repository");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    await mkdir(repository);
    const fixture = new DatabaseSync(join(repository, snapshotPath));
    try {
      fixture.exec(`
        CREATE TABLE parents (code TEXT UNIQUE, title TEXT);
        CREATE TABLE orders (id INTEGER PRIMARY KEY, code INTEGER REFERENCES parents(code), state TEXT);
        WITH RECURSIVE rows(id) AS (
          VALUES (1) UNION ALL SELECT id + 1 FROM rows WHERE id < 120
        )
        INSERT INTO parents SELECT 'old-' || id, 'Past customer' FROM rows;
        INSERT INTO parents VALUES ('1', 'Exact parent'), ('001', 'Wrong parent'), ('2', 'Unfiltered parent');
        INSERT INTO orders VALUES (1, 2, 'Other'), (2, 1, 'Pending');
        CREATE TABLE folders (id INTEGER PRIMARY KEY, caption TEXT);
        INSERT INTO folders VALUES (31, 'Shipping folder');
        CREATE TABLE notes (folder INTEGER REFERENCES folders(id), description TEXT);
        INSERT INTO notes VALUES (NULL, 'No folder');
        CREATE TABLE many_keys (
          marker TEXT,
          ${Array.from(
            { length: 33 },
            (_, index) => `folder_${index} REFERENCES folders(id)`,
          ).join(", ")}
        );
        INSERT INTO many_keys (marker) VALUES ('Many references');
        CREATE TABLE "${east}" (id INTEGER PRIMARY KEY, label TEXT);
        CREATE TABLE "${west}" (id INTEGER PRIMARY KEY, label TEXT);
        INSERT INTO "${east}" VALUES (1, 'East warehouse');
        INSERT INTO "${west}" VALUES (1, 'West warehouse');
        CREATE TABLE long_choice (
          marker TEXT,
          ref INTEGER REFERENCES "${east}"(id) REFERENCES "${west}"(id)
        );
        INSERT INTO long_choice VALUES ('Long names', 1);
        CREATE TABLE shipments (
          id INTEGER PRIMARY KEY, state TEXT,
          buyer INTEGER REFERENCES parents(code), folder INTEGER REFERENCES folders(id)
        );
        WITH RECURSIVE rows(id) AS (
          VALUES (1) UNION ALL SELECT id + 1 FROM rows WHERE id < 66
        )
        INSERT INTO shipments SELECT id, 'Waiting', 1, 31 FROM rows;

      `);
    } finally {
      fixture.close();
    }
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-q");
    git("add", ".");
    git(...testGitIdentity, "commit", "-qm", "Initial");
    const session = await service.api.create(
      repository,
      "外部キーで親行を確認",
    );
    const snapshot = join(session.cwd, snapshotPath);
    const original = await readFile(snapshot);
    const filenames = await readdir(session.cwd);
    const browser = await launchChromium();
    const screenshot = process.env.GROVE_SQLITE_RELATED_SCREENSHOT;
    const pageErrors: string[] = [];
    try {
      const page = await browser.newPage({
        viewport: { width: 1360, height: 840 },
      });
      page.setDefaultTimeout(8_000);
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await openSnapshot(page, service, session.id, "ja");
      const preview = page.getByRole("region", {
        name: "SQLite スナップショット",
      });
      await preview
        .getByRole("combobox", { name: "テーブル", exact: true })
        .selectOption({ label: "orders" });
      await preview.getByText("行を絞り込む", { exact: true }).press("Enter");
      await preview
        .getByRole("combobox", { name: "列", exact: true })
        .selectOption({ label: "state" });
      await preview
        .getByRole("textbox", { name: "値", exact: true })
        .fill("Pending");
      await preview
        .getByRole("button", { name: "絞り込む", exact: true })
        .press("Enter");
      const row = preview.getByRole("row").filter({
        has: page.getByRole("cell", { name: "Pending", exact: true }),
      });
      await row.waitFor();
      assert.equal(await row.count(), 1);
      const opener = row.getByRole("button", {
        name: "参照先の行",
        exact: true,
      });
      await opener.press("Enter");
      const dialog = page.getByRole("dialog", { name: "参照先の行" });
      await dialog
        .getByRole("cell", { name: "Exact parent", exact: true })
        .waitFor();
      assert.deepEqual(await dialog.getByRole("cell").allTextContents(), [
        "1",
        "Exact parent",
      ]);
      if (screenshot) await page.screenshot({ path: `${screenshot}-ja.png` });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert(
        await opener.evaluate((button) => button === document.activeElement),
      );
      assert.deepEqual(
        await preview
          .getByRole("region", { name: "テーブルの行" })
          .getByRole("row")
          .nth(1)
          .getByRole("cell")
          .allTextContents(),
        ["2", "1", "Pending"],
      );
      assert.equal(
        await preview
          .getByRole("textbox", { name: "値", exact: true })
          .inputValue(),
        "Pending",
      );
      await page.close();
      const english = await browser.newPage({
        viewport: { width: 760, height: 720 },
      });
      english.setDefaultTimeout(8_000);
      english.on("pageerror", (error) => pageErrors.push(error.message));
      await openSnapshot(english, service, session.id, "en");
      await checkForeignKeyChoiceAndCancel(english, screenshot);
      assert.deepEqual(pageErrors, []);
    } finally {
      await browser.close();
    }
    assert.deepEqual(await readFile(snapshot), original);
    assert.deepEqual(await readdir(session.cwd), filenames);
  } finally {
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
