import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const folder = "orders/database/migrations";
const existingName = "V001__orders.sql";
const screenshots = process.env.GROVE_FLYWAY_SCREENSHOTS;
const originalSql = "CREATE TABLE orders (id INT PRIMARY KEY);\n";

async function openGrove(
  page: Page,
  service: Service,
  session: string,
  locale: "ja" | "en",
) {
  page.setDefaultTimeout(6_000);
  await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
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
    ),
  );
  await page.addInitScript(
    ({ session, locale }) => {
      localStorage.setItem("current", JSON.stringify(session));
      localStorage.setItem("grove.locale", locale);
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { session, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
}

test("作業ツリーで Flyway の SQL 保存先を確認してからファイルを作り、エディターで開く", async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), "grove-flyway-browser-"));
  context.after(() => rm(scratch, { recursive: true, force: true }));
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const repository = join(scratch, "repo");
  await mkdir(join(repository, folder), { recursive: true });
  await writeFile(join(repository, folder, existingName), originalSql);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository }).toString("utf8");
  git("init", "-qb", "main");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "初期状態");
  const head = git("rev-parse", "HEAD");
  const originalPath = join(repository, folder, existingName);
  await writeFile(originalPath, `${originalSql}-- staged\n`);
  git("add", "--", `${folder}/${existingName}`);
  const originalDraft = `${originalSql}-- unstaged\n`;
  await writeFile(originalPath, originalDraft);
  const originalIndex = await readFile(join(repository, ".git", "index"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  context.after(async () => {
    await service.shutdown();
    service.store.db.close();
  });
  const session = await service.api.create(repository, "注文 DB");
  const browser = await launchChromium();
  context.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1360, height: 860 },
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await openGrove(page, service, session.id, "ja");

  await page.getByTitle("コマンドパレット", { exact: true }).click();
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("Flyway");
  await palette.getByRole("option", { name: /Flyway SQL を作成/ }).click();
  const dialog = page.getByRole("dialog", { name: "Flyway SQL を作成" });
  await dialog
    .getByRole("textbox", { name: "作業ツリー内のフォルダー" })
    .fill(folder);
  const version = dialog.getByRole("textbox", { name: "バージョン" });
  await version.fill("01.0");
  const description = dialog.getByRole("textbox", { name: "説明" });
  await description.fill("add payment date");
  await description.press("Enter");
  await dialog.getByRole("alert").getByText(new RegExp(existingName)).waitFor();
  await version.fill("2");
  await description.press("Enter");
  const newName = "V2__add_payment_date.sql";
  await dialog.getByText(`${folder}/${newName}`, { exact: true }).waitFor();
  assert.deepEqual(await readdir(join(session.cwd, folder)), [existingName]);
  const create = dialog.getByRole("button", { name: "作成して開く" });
  assert.equal(
    await create.evaluate((element) => element === document.activeElement),
    true,
  );
  if (screenshots)
    await page.screenshot({ path: join(screenshots, "flyway-ja.png") });
  await page.evaluate(() => {
    const invoke = window.grove.invoke;
    window.grove.invoke = async (method, ...args) => {
      if (method === "createFlywaySql") {
        await new Promise<void>((resolve) => {
          window.addEventListener("finish-flyway-request", () => resolve(), {
            once: true,
          });
        });
      }
      return invoke(method, ...args);
    };
  });
  await create.press("Enter");
  await dialog.getByText("処理中…", { exact: true }).waitFor();
  assert.equal(
    await dialog
      .getByRole("button", { name: "閉じる", exact: true })
      .last()
      .isDisabled(),
    true,
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "visible" });
  await dialog.locator("button.backdrop").click({ position: { x: 5, y: 5 } });
  await dialog.waitFor({ state: "visible" });
  await page.evaluate(() =>
    window.dispatchEvent(new Event("finish-flyway-request")),
  );
  await dialog.waitFor({ state: "hidden" });
  await page.getByTitle(`${folder}/${newName}`, { exact: true }).waitFor();
  await page.locator(".monaco-editor").first().waitFor();
  assert.equal(await readFile(join(session.cwd, folder, newName), "utf8"), "");
  assert.equal(
    await readFile(join(session.cwd, folder, existingName), "utf8"),
    originalSql,
  );
  assert.deepEqual(await readdir(join(repository, folder)), [existingName]);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(await readFile(originalPath, "utf8"), originalDraft);
  assert.deepEqual(
    await readFile(join(repository, ".git", "index")),
    originalIndex,
  );
  assert.equal(
    git("--no-optional-locks", "status", "--porcelain"),
    `MM ${folder}/${existingName}\n`,
  );

  const english = await browser.newPage({
    viewport: { width: 560, height: 760 },
  });
  english.on("pageerror", (error) => pageErrors.push(error.message));
  await openGrove(english, service, session.id, "en");
  await english.getByTitle("Command palette", { exact: true }).click();
  const englishPalette = english.getByRole("dialog", {
    name: "Command palette",
  });
  await englishPalette.getByRole("combobox").fill("Flyway");
  await englishPalette
    .getByRole("option", { name: /Create Flyway SQL/ })
    .click();
  const englishDialog = english.getByRole("dialog", {
    name: "Create Flyway SQL",
  });
  await englishDialog
    .getByRole("textbox", { name: "Worktree folder" })
    .fill(folder);
  await englishDialog
    .getByRole("combobox", { name: "Type" })
    .selectOption("callback");
  const event = englishDialog.getByRole("combobox", { name: "Event name" });
  await event.selectOption("beforeMigrate");
  await englishDialog
    .getByRole("textbox", { name: "Description (optional)" })
    .fill("set application name");
  await englishDialog.getByText("Naming rules", { exact: true }).click();
  await englishDialog.getByRole("textbox", { name: "Separator" }).fill("--");
  await englishDialog
    .getByRole("textbox", { name: "Extensions (comma-separated)" })
    .fill(".ddl,.sql");
  await englishDialog
    .getByRole("button", { name: "Check destination" })
    .click();
  const callback = `${folder}/beforeMigrate--set_application_name.ddl`;
  await englishDialog.getByText(callback, { exact: true }).waitFor();
  const section = englishDialog.locator("section");
  assert.equal(
    await section.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
    true,
  );
  if (screenshots)
    await english.screenshot({
      path: join(screenshots, "flyway-en-narrow.png"),
    });
  await englishDialog.getByRole("button", { name: "Create and open" }).click();
  await englishDialog.waitFor({ state: "hidden" });
  await english.getByTitle(callback, { exact: true }).waitFor();
  assert.equal(await readFile(join(session.cwd, callback), "utf8"), "");
  assert.deepEqual(pageErrors, []);
});
