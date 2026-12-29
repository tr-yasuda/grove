import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const root = "resources/db/master.xml";
const child = "resources/db/steps.yaml";
const source = `<databaseChangeLog xmlns="http://www.liquibase.org/xml/ns/dbchangelog">
  <changeSet author="db-team" id="initial"><sql>SELECT 1;</sql></changeSet>
  <include file="steps.yaml" relativeToChangelogFile="true"/>
  <changeSet author="db-team" id="archived"><sql>SELECT 2;</sql></changeSet>
</databaseChangeLog>`;
const childSource = `databaseChangeLog:
  - changeSet:
      id: accounts
      author: db-team
      changes:
        - sqlFile:
            path: sql/accounts.sql
`;
const nextRoot = `<databaseChangeLog xmlns="http://www.liquibase.org/xml/ns/dbchangelog">
  <include file="steps.yaml" relativeToChangelogFile="true"/>
  <changeSet author="db-team" id="initial"><sql>SELECT 1;</sql></changeSet>
  <changeSet author="db-team" id="customer"><sql>SELECT 3;</sql></changeSet>
</databaseChangeLog>`;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

test("レビューで Liquibase を比較し、比較元と作業ツリーの宣言を開く", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-liquibase-browser-"));
  const repo = join(scratch, "repo");
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  const browser = await launchChromium();
  try {
    await mkdir(join(repo, "resources/db"), { recursive: true });
    await mkdir(join(repo, "resources/sql"));
    await writeFile(join(repo, root), source);
    await writeFile(join(repo, child), childSource);
    await writeFile(join(repo, "resources/sql/accounts.sql"), "SELECT 10;\n");
    git(repo, "init", "-qb", "main", "--template=");
    git(repo, "add", ".");
    git(repo, ...testGitIdentity, "commit", "-qm", "Base changelog");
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
    for (const locale of ["ja", "en"] as const) {
      const label = <T>(ja: T, en: T) => (locale === "ja" ? ja : en);
      const session = await service.api.create(
        repo,
        label("マイグレーションをレビュー", "Review migrations"),
      );
      const checkpointSource = source.replace(
        '  <changeSet author="db-team" id="archived"',
        '  <!-- Saved checkpoint -->\n  <changeSet author="db-team" id="archived"',
      );
      await writeFile(join(session.cwd, root), checkpointSource);
      const checkpoint = await service.api.inspect(session.id);
      assert.equal(git(session.cwd, "cat-file", "-t", checkpoint.rev), "tree");
      await writeFile(join(session.cwd, root), nextRoot);
      await writeFile(
        join(session.cwd, "resources/sql/accounts.sql"),
        "SELECT 20;\n",
      );
      const page = await browser.newPage({
        viewport: label(
          { width: 1340, height: 840 },
          { width: 760, height: 720 },
        ),
      });
      page.setDefaultTimeout(8_000);
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.exposeFunction(
        "invoke",
        (method: string, ...args: unknown[]) =>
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
      const title = label("Liquibase の差分", "Liquibase changes");
      const button = page.getByRole("button", { name: title, exact: true });
      await button.click();
      const dialog = page.getByRole("dialog", { name: title });
      const rootField = dialog.getByRole("textbox", {
        name: label("ルート changelog", "Root changelog"),
      });
      assert.equal(
        await rootField.evaluate((field) => field === document.activeElement),
        true,
      );
      await rootField.fill(root);
      await dialog
        .getByRole("textbox", {
          name: label("検索ディレクトリー", "Search directory"),
        })
        .fill("resources");
      const compare = dialog.getByRole("button", {
        name: label("比較する", "Compare"),
        exact: true,
      });
      await compare.click();
      const rows = dialog
        .getByRole("region", {
          name: label("changeset の差分", "Changeset differences"),
        })
        .getByRole("listitem");
      await rows.last().waitFor();
      const entries = await rows.allTextContents();
      assert.equal(entries.length, 4);
      assert.match(
        entries[0],
        label(
          /変更 · 並べ替え.*db\/steps\.yaml::accounts::db-team/,
          /Changed · Reordered.*db\/steps\.yaml::accounts::db-team/,
        ),
      );
      assert.match(
        entries[1],
        label(/並べ替え.*::initial/, /Reordered.*::initial/),
      );
      assert.match(entries[2], label(/追加.*::customer/, /Added.*::customer/));
      assert.match(
        entries[3],
        label(/削除.*::archived/, /Removed.*::archived/),
      );
      const screenshots = process.env.GROVE_LIQUIBASE_SCREENSHOTS;
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `liquibase-${locale}.png`),
        });

      const baseline = rows.last().getByRole("button", {
        name: label(`比較元 ${root}:4`, `Baseline ${root}:4`),
      });
      assert.match(
        await baseline.evaluate(
          (element) => getComputedStyle(element).textDecorationLine,
        ),
        /underline/,
      );
      await baseline.click();
      const declaration = dialog.getByRole("region", {
        name: label("比較元の宣言", "Baseline declaration"),
      });
      await declaration
        .locator("mark")
        .getByText(/archived/)
        .waitFor();
      await declaration
        .getByRole("button", { name: label("差分に戻る", "Back to changes") })
        .click();
      assert.equal(
        await baseline.evaluate(
          (element) => element === document.activeElement,
        ),
        true,
      );

      const unresolvedRoot = nextRoot.replace(
        "</databaseChangeLog>",
        '  <includeAll path="dynamic"/>\n</databaseChangeLog>',
      );
      await writeFile(join(session.cwd, root), unresolvedRoot);
      await compare.click();
      await dialog
        .getByText(
          label(
            "比較できない箇所があります。全体の変更と順序は確定できません。",
            "Some inputs could not be compared. The full changes and order are unknown.",
          ),
        )
        .waitFor();
      assert.equal(
        await dialog
          .getByText(label("並べ替え", "Reordered"), { exact: true })
          .count(),
        0,
      );
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `liquibase-diagnostic-${locale}.png`),
        });
      await writeFile(join(session.cwd, root), nextRoot);
      await dialog
        .getByText(label("閉じる", "Close"), {
          exact: true,
        })
        .click();
      await page
        .getByRole("combobox", { name: label("比較元", "From"), exact: true })
        .selectOption(checkpoint.rev);
      await button.click();
      await rootField.fill(root);
      await dialog
        .getByRole("textbox", {
          name: label("検索ディレクトリー", "Search directory"),
        })
        .fill("resources");
      await compare.click();
      await rows
        .last()
        .getByRole("button", {
          name: label(`比較元 ${root}:5`, `Baseline ${root}:5`),
        })
        .click();
      await declaration
        .locator("mark")
        .getByText(/archived/)
        .waitFor();
      await declaration.getByText(/Saved checkpoint/).waitFor();
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `liquibase-checkpoint-${locale}.png`),
        });
      await declaration
        .getByRole("button", { name: label("差分に戻る", "Back to changes") })
        .click();

      await writeFile(join(session.cwd, child), `\n${childSource}`);
      const openChild = rows.first().getByRole("button", {
        name: label(`作業ツリー ${child}:2`, `Worktree ${child}:2`),
      });
      await openChild.click();
      await dialog
        .getByText(
          label(
            "比較後にファイルが変わりました。比較し直してください。",
            "The file changed after comparison. Compare again.",
          ),
        )
        .waitFor();
      await compare.click();
      await rows
        .first()
        .getByRole("button", {
          name: label(`作業ツリー ${child}:3`, `Worktree ${child}:3`),
        })
        .click();
      await dialog.waitFor({ state: "hidden" });
      await page.getByText("id: accounts", { exact: true }).first().waitFor();
      assert.deepEqual(pageErrors, []);
      assert.equal(git(repo, "status", "--porcelain"), "");
      await page.close();
    }
  } finally {
    await browser.close();
    await service.shutdown();
    service.store.db.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
