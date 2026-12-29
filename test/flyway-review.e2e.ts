import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function put(cwd: string, path: string, content: string) {
  await mkdir(dirname(join(cwd, path)), { recursive: true });
  await writeFile(join(cwd, path), content);
}

const renamedFrom = "billing/sql/V2__invoice.sql";
const renamedTo = "billing/sql/V002.0__issue_invoice.sql";
const repeatable = "orders/sql/R__order_totals.sql";
const repeatableBefore =
  "select count(*) from orders;\r\nselect id from orders;\nselect 1;\rselect 2;";
const repeatableAfter =
  "select count(*) from orders;\nselect id from orders;\r\nselect 1;\rselect 2;";
const added = "orders/sql/V10__archive_orders.sql";
const conflict = "orders/sql/V12__reconcile.sql";
const competing = "billing/sql/V012.0__set_balance.sql";
const config = `${repeatable}.conf`;

for (const locale of ["ja", "en"] as const) {
  test(`複数ルートを比較し、差分と衝突のソースを実際に開く (${locale})`, async (context) => {
    const label = <T>(ja: T, en: T) => (locale === "ja" ? ja : en);
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-flyway-review-browser-"),
    );
    const repo = join(scratch, "repo");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(":memory:", () => {});
    context.after(async () => {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    });
    await put(repo, renamedFrom, "select 2;\n");
    await put(repo, repeatable, repeatableBefore);
    await put(repo, "orders/sql/.gitattributes", "R__order_totals.sql -text\n");
    await put(repo, conflict, "select 12;\n");
    git(repo, "init", "-qb", "main", "--template=");
    git(repo, "add", ".");
    git(repo, ...testGitIdentity, "commit", "-qm", "Base migrations");
    const session = await service.api.create(repo, "Flyway SQL");
    await rename(join(session.cwd, renamedFrom), join(session.cwd, renamedTo));
    await put(session.cwd, added, "select 10;\n");
    await put(session.cwd, competing, "select 120;\n");
    await put(session.cwd, repeatable, repeatableAfter);
    await put(session.cwd, config, "executeInTransaction=false\n");
    const head = git(session.cwd, "rev-parse", "HEAD");
    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "[]",
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    const browser = await launchChromium();
    context.after(() => browser.close());
    const page = await browser.newPage({
      viewport: label(
        { width: 1400, height: 900 },
        { width: 760, height: 750 },
      ),
    });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
      dispatchDesktopRequest(handlers, method, args),
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        window.grove = {
          invoke: (...args) => window.invoke(...args),
          on: () => () => {},
        };
      },
      { id: session.id, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    const title = label("Flyway SQL の差分", "Flyway SQL changes");
    const open = page.getByRole("button", { name: title, exact: true });
    await open.waitFor();
    const bounds = await open.boundingBox();
    assert(
      bounds &&
        bounds.x >= 0 &&
        bounds.x + bounds.width <= (page.viewportSize()?.width ?? 0),
    );
    await open.click();
    const dialog = page.getByRole("dialog", { name: title });
    const roots = dialog.getByRole("textbox", {
      name: label("SQL ルート", "SQL roots"),
    });
    assert.equal(
      await roots.evaluate((element) => element === document.activeElement),
      true,
    );
    const compare = dialog.getByRole("button", {
      name: label("比較する", "Compare"),
    });
    const screenshotDir = process.env.GROVE_FLYWAY_REVIEW_SCREENSHOTS;
    await roots.fill(
      Array.from({ length: 17 }, (_, index) => `db${index}`).join("\n"),
    );
    await compare.click();
    await dialog
      .getByRole("alert")
      .filter({
        hasText: label("SQL ルートは最大16個", "Enter at most 16 SQL roots"),
      })
      .waitFor();
    await roots.fill("billing/sql\n./orders/sql");
    await compare.click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: label("2行目", "Line 2") })
      .waitFor();
    if (screenshotDir)
      await page.screenshot({
        path: join(screenshotDir, `flyway-input-${locale}.png`),
      });
    await roots.fill("billing/sql\norders/sql\nbilling/sql");
    await compare.click();
    await dialog
      .getByText(label("衝突 1 件 · 差分 3 件", "Collisions 1 · Changes 3"), {
        exact: true,
      })
      .waitFor();
    const changes = dialog.getByRole("region", {
      name: label("移行ファイルの差分", "Migration file changes"),
    });
    const collisions = dialog.getByRole("region", {
      name: label("移行の衝突", "Migration collisions"),
    });
    await changes
      .getByText(label("改名・移動", "Renamed or moved"), { exact: true })
      .waitFor();
    const changesText = await changes.innerText();
    assert(changesText.indexOf("V2") < changesText.indexOf("V10"));
    assert.match(changesText, /\.sql\.conf/);
    await collisions
      .getByRole("button", {
        name: label("作業ツリー", "Worktree") + " · " + competing,
      })
      .waitFor();
    if (screenshotDir)
      await page.screenshot({
        path: join(screenshotDir, `flyway-review-${locale}.png`),
      });
    const source = page.getByRole("dialog", {
      name: label("比較時点のソース", "Captured source"),
    });
    await changes
      .getByRole("button", {
        name: label("比較元", "Before") + " · " + renamedFrom,
      })
      .click();
    const sourceText = source.getByRole("textbox", {
      name: label("ソース本文", "Source text"),
    });
    await sourceText.waitFor();
    assert.equal(await sourceText.inputValue(), "select 2;\n");
    await page.keyboard.press("Escape");
    const plain =
      "select count(*) from orders;\nselect id from orders;\nselect 1;\nselect 2;";
    const marked = [
      "select count(*) from orders; [CRLF]\nselect id from orders; [LF]\nselect 1; [CR]\nselect 2;",
      "select count(*) from orders; [LF]\nselect id from orders; [CRLF]\nselect 1; [CR]\nselect 2;",
    ];
    for (const [index, side] of [
      label("比較元", "Before"),
      label("作業ツリー", "Worktree"),
    ].entries()) {
      await changes
        .getByRole("button", { name: `${side} · ${repeatable}`, exact: true })
        .click();
      assert.equal(await sourceText.inputValue(), plain);
      await source
        .getByText(
          label(
            "改行コード CRLF, LF, CR · 末尾に改行なし",
            "Line endings CRLF, LF, CR · No final line break",
          ),
          { exact: true },
        )
        .waitFor();
      await source
        .getByRole("checkbox", {
          name: label("改行を表示", "Show line endings"),
        })
        .check();
      assert.equal(await sourceText.inputValue(), marked[index]);
      if (index === 1 && screenshotDir)
        await page.screenshot({
          path: join(screenshotDir, `flyway-line-endings-${locale}.png`),
        });
      await page.keyboard.press("Escape");
    }
    const configButton = changes.getByRole("button", {
      name: label("作業ツリー", "Worktree") + " · " + config,
    });
    await put(session.cwd, config, "executeInTransaction=true\n");
    await configButton.click();
    await sourceText.waitFor();
    assert.equal(await sourceText.inputValue(), "executeInTransaction=false\n");
    if (screenshotDir)
      await page.screenshot({
        path: join(screenshotDir, `flyway-source-${locale}.png`),
      });
    await page.keyboard.press("Escape");
    assert.equal(
      await configButton.evaluate(
        (element) => element === document.activeElement,
      ),
      true,
    );
    assert.equal(
      await readFile(join(session.cwd, config), "utf8"),
      "executeInTransaction=true\n",
    );
    await roots.fill("billing/sql\nmissing/sql");
    assert.equal(await changes.count(), 0);
    await compare.click();
    await dialog
      .getByRole("alert")
      .getByText("missing/sql", { exact: true })
      .waitFor();
    assert.equal(await changes.count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(
      await open.evaluate((element) => element === document.activeElement),
      true,
    );
    assert.equal(git(session.cwd, "rev-parse", "HEAD"), head);
    assert.equal(git(session.cwd, "diff", "--cached"), "");
    assert.equal(git(repo, "status", "--porcelain"), "");
    assert.deepEqual(pageErrors, []);
  });
}
