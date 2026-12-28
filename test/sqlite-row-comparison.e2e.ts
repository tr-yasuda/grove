import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-sqlite-row-comparison-"));
const repository = join(scratch, "repo");
const screenshots = process.env.GROVE_SQLITE_ROW_COMPARISON_SCREENSHOTS;
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});

function createSnapshot(file: string, sql: string) {
  const database = new DatabaseSync(join(repository, file));
  try {
    database.exec(sql);
  } finally {
    database.close();
  }
}

async function openPreview(page: Page, id: string, locale: "ja" | "en") {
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
        on: () => () => {},
      };
    },
    { id, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.getByTitle("before.sqlite", { exact: true }).click();
}

try {
  mkdirSync(repository);
  const schema = `CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT);
    CREATE TABLE tokens (id BLOB PRIMARY KEY, status TEXT);`;
  createSnapshot(
    "before.sqlite",
    schema +
      `INSERT INTO orders VALUES (1, 'pending'), (9007199254740992, 'moved');
       INSERT INTO tokens VALUES (X'11', 'issued'), (X'22', 'issued');`,
  );
  createSnapshot(
    "after.sqlite",
    schema +
      `INSERT INTO orders VALUES (1, 'approved'), (9007199254740993, 'moved');
       INSERT INTO tokens VALUES (X'11', 'used'), (X'22', 'revoked');`,
  );
  createSnapshot(
    "large.sqlite",
    schema +
      `
      WITH RECURSIVE ids(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM ids WHERE id < 2001)
      INSERT INTO orders SELECT id, NULL FROM ids;
    `,
  );
  createSnapshot(
    "different-key.sqlite",
    "CREATE TABLE orders (id INTEGER, status TEXT PRIMARY KEY);",
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-qb", "main");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const session = await service.api.create(repository, "注文の状態を比較");
  const snapshots = ["before.sqlite", "after.sqlite"].map((file) =>
    join(session.cwd, file),
  );
  const original = snapshots.map((snapshot) => readFileSync(snapshot));
  const paths = readdirSync(session.cwd);
  const browser = await launchChromium();
  const errors: string[] = [];
  try {
    for (const locale of ["ja", "en"] as const) {
      const tr = (ja: string, en: string) => (locale === "ja" ? ja : en);
      const page = await browser.newPage({
        viewport:
          locale === "ja"
            ? { width: 1360, height: 840 }
            : { width: 760, height: 720 },
      });
      page.setDefaultTimeout(5_000);
      page.on("pageerror", (error) => errors.push(error.message));
      await openPreview(page, session.id, locale);
      const preview = page.getByRole("region", {
        name: tr("SQLite スナップショット", "SQLite snapshot"),
      });
      await preview
        .getByRole("cell", { name: "pending", exact: true })
        .waitFor();
      const opener = preview.getByRole("button", {
        name: tr("行を比較", "Compare rows"),
        exact: true,
      });
      await opener.press("Enter");
      const dialog = page.getByRole("dialog", {
        name: tr("SQLite の行比較", "Compare SQLite rows"),
      });
      const target = dialog.getByRole("combobox", {
        name: tr("比較先", "After"),
      });
      assert(
        await target.evaluate((field) => field === document.activeElement),
      );
      await target.selectOption({ label: "after.sqlite" });
      const compare = dialog.getByRole("button", {
        name: tr("比較を実行", "Compare"),
        exact: true,
      });
      await compare.press("Enter");
      const list = dialog.getByRole("list", {
        name: tr("行の差分", "Row differences"),
      });
      const changed = list.getByRole("button", {
        name: tr("変更 1", "Changed 1"),
        exact: true,
      });
      await changed.click();
      const values = dialog.getByRole("table", {
        name: tr("選択した行の差分", "Selected row differences"),
      });
      await values.getByText("pending", { exact: true }).waitFor();
      await values.getByText("approved", { exact: true }).waitFor();
      if (screenshots)
        await page.screenshot({ path: `${screenshots}-${locale}.png` });
      const removed = list.getByRole("button", {
        name: tr("削除 9007199254740992", "Removed 9007199254740992"),
        exact: true,
      });
      await removed.press("Enter");
      await values.getByText("moved", { exact: true }).waitFor();
      assert.equal(
        await values.getByText(tr("行なし", "No row"), { exact: true }).count(),
        2,
      );
      await list
        .getByRole("button", {
          name: tr("追加 9007199254740993", "Added 9007199254740993"),
          exact: true,
        })
        .press("Enter");
      await values.getByText("9007199254740993", { exact: true }).waitFor();

      if (locale === "ja") {
        for (const [file, error] of [
          ["large.sqlite", /比較先.*2,000行の比較上限.*未比較/],
          ["different-key.sqlite", /主キーの定義が一致しない/],
        ] as const) {
          await target.selectOption({ label: file });
          await compare.press("Enter");
          await dialog.getByRole("alert").filter({ hasText: error }).waitFor();
          assert.equal(await list.count(), 0);
        }
      }
      await page.keyboard.press("Escape");
      assert(
        await opener.evaluate((button) => button === document.activeElement),
      );
      await preview
        .getByRole("cell", { name: "pending", exact: true })
        .waitFor();
      if (locale === "ja") {
        await preview
          .getByRole("combobox", { name: "テーブル", exact: true })
          .selectOption({ label: "tokens" });
        await opener.press("Enter");
        await target.selectOption({ label: "after.sqlite" });
        await compare.press("Enter");
        await list
          .getByRole("button", { name: "変更 X'11'", exact: true })
          .press("Enter");
        await values.getByText("used", { exact: true }).waitFor();
        await list
          .getByRole("button", { name: "変更 X'22'", exact: true })
          .press("Enter");
        await values.getByText("revoked", { exact: true }).waitFor();
        await page.keyboard.press("Escape");
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(readdirSync(session.cwd), paths);
    assert.deepEqual(
      snapshots.map((snapshot) => readFileSync(snapshot)),
      original,
    );
  } finally {
    await browser.close();
  }
} finally {
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
