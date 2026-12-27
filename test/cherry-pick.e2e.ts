import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { Page } from "playwright";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import type { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { createCherryPickFixture } from "./fixtures/cherryPick.ts";

const screenshots = process.env.GROVE_CHERRY_PICK_SCREENSHOTS;
async function screenshot(page: Page, name: string) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name) });
}

async function mountApp(
  page: Page,
  service: Service,
  id: string,
  locale = "ja",
) {
  page.setDefaultTimeout(8_000);
  await page.exposeFunction("invoke", (method: string, ...args: unknown[]) =>
    dispatchDesktopRequest(
      {
        ...service.api,
        setDialogLanguage() {},
        flushDraftStorage() {},
        reloadRenderer: async () => {},
        pluginCatalog: async () => "",
        choose: async () => undefined,
        terminal: async () => {},
        input() {},
        terminalDrained() {},
      },
      method,
      args,
    ),
  );
  await page.addInitScript(
    (session) => {
      localStorage.setItem("current", JSON.stringify(session.id));
      localStorage.setItem("grove.locale", session.locale);
      window.grove = {
        invoke: (method, ...args) => window.invoke(method, ...args),
        on: () => () => {},
      };
    },
    { id, locale },
  );

  await page.goto(new URL("../dist/index.html", import.meta.url).href);
}

test("親との差分を確認したコミットだけを新しいセッションに取り込む", async (t) => {
  const fixture = await createCherryPickFixture({ objectFormat: "sha256" });
  t.after(fixture.close);
  const {
    git,
    gitAt,
    service,
    parent,
    repo,
    incoming,
    base,
    session: source,
  } = fixture;
  const browser = await launchChromium();
  t.after(() => browser.close());
  const sibling = await service.api.create(repo, "Sibling rates");
  await writeFile(join(repo, "local.txt"), "Original worktree\n");
  git("add", "local.txt");
  await writeFile(join(source.cwd, "rates.txt"), "Current uncommitted rate\n");
  await writeFile(join(sibling.cwd, "rates.txt"), "Sibling uncommitted rate\n");
  const status = (cwd: string) => gitAt(cwd, "status", "--porcelain=v1");
  const originalStatus = status(repo);
  const siblingStatus = status(sibling.cwd);
  const sourceStatus = status(source.cwd);

  const page = await browser.newPage({
    viewport: { width: 1220, height: 810 },
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mountApp(page, service, source.id);
  await page
    .getByRole("button", { name: "Git のコミットを比較", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Git のコミットを比較" });
  await dialog
    .getByRole("combobox", { name: "比較先", exact: true })
    .selectOption("refs/heads/incoming");
  await dialog
    .getByRole("button", { name: "親と比較する", exact: true })
    .click({ timeout: 5_000 });
  await dialog.getByText(parent, { exact: true }).waitFor();
  await dialog.getByText(incoming, { exact: true }).waitFor();
  await dialog.getByText("Incoming", { exact: true }).first().waitFor();
  await screenshot(page, "cherry-pick-ja-diff.png");
  const preview = dialog.getByRole("button", {
    name: "新規セッションに取り込む",
    exact: true,
  });
  await preview.click();
  await dialog.getByText(base, { exact: true }).waitFor();
  await dialog.getByText("Adjust rates", { exact: true }).waitFor();
  await dialog.getByText("Current rates · HEAD", { exact: true }).waitFor();
  await screenshot(page, "cherry-pick-ja-confirm.png");
  assert.equal(service.store.list().length, 2);
  git("update-ref", "refs/heads/incoming", base, incoming);
  await dialog
    .getByRole("button", { name: "取り込みを確定する", exact: true })
    .click();
  await dialog
    .getByText("コミットを取り込みました。", { exact: true })
    .waitFor();
  const created = service.store
    .list()
    .find(({ id }) => id !== source.id && id !== sibling.id);
  assert.ok(created);
  assert.notEqual(created.cwd, source.cwd);
  assert.equal(gitAt(created.cwd, "rev-parse", "HEAD^"), base);
  assert.equal(
    gitAt(created.cwd, "log", "-1", "--format=%B"),
    "Adjust rates\n\n(cherry picked from commit " + incoming + ")",
  );
  assert.equal(
    await readFile(join(created.cwd, "rates.txt"), "utf8"),
    "Incoming\n",
  );
  assert.equal(
    await readFile(join(created.cwd, "target.txt"), "utf8"),
    "Target\n",
  );
  assert.equal(status(created.cwd), "");
  assert.equal(git("rev-parse", "HEAD"), base);
  assert.equal(git("rev-parse", "incoming"), base);
  assert.equal(gitAt(source.cwd, "rev-parse", "HEAD"), base);
  assert.equal(gitAt(sibling.cwd, "rev-parse", "HEAD"), base);
  assert.deepEqual(
    [status(repo), status(source.cwd), status(sibling.cwd)],
    [originalStatus, sourceStatus, siblingStatus],
  );
  await dialog
    .getByRole("button", { name: "新規セッションを開く", exact: true })
    .click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(
    (id) => localStorage.getItem("current") === JSON.stringify(id),
    created.id,
  );
  assert.deepEqual(errors, []);
});

test("狭い英語の画面から競合を確認し、既存の競合画面を開ける", async (t) => {
  const fixture = await createCherryPickFixture({ conflict: true });
  t.after(fixture.close);
  const { session, service, base, gitAt, incoming } = fixture;
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 480, height: 730 } });
  await mountApp(page, service, session.id, "en");
  await page.getByRole("button", { name: "Command palette" }).click();
  const commands = page.getByRole("dialog", { name: "Command palette" });
  await commands.getByRole("combobox").fill("Compare Git commits");
  await commands.getByRole("option", { name: /Compare Git commits/ }).waitFor();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Compare Git commits" });
  await dialog
    .getByRole("combobox", { name: "Target", exact: true })
    .selectOption("refs/heads/incoming");
  const parent = dialog.getByRole("button", {
    name: "Compare with parent",
    exact: true,
  });
  await parent.click();
  await dialog.getByText("Incoming", { exact: true }).first().waitFor();
  await dialog.getByText("First parent commit").waitFor();
  assert.equal(
    await dialog.getByRole("textbox", { name: "Base commit ID" }).count(),
    0,
  );
  await screenshot(page, "cherry-pick-en-diff.png");
  const prepare = dialog.getByRole("button", {
    name: "Cherry-pick into new session",
    exact: true,
  });
  await prepare.press("Enter");
  const heading = dialog.getByRole("heading", {
    name: "Cherry-pick into a new session",
  });
  assert.equal(
    await heading.evaluate((element) => document.activeElement === element),
    true,
  );
  await dialog
    .getByRole("button", { name: "Back to comparison" })
    .press("Enter");
  assert.equal(
    await parent.evaluate((element) => document.activeElement === element),
    true,
  );
  await parent.press("Enter");
  await prepare.press("Enter");
  await dialog.getByText(base, { exact: true }).waitFor();
  assert.equal(
    await dialog
      .locator("section.dialog")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
  );
  await screenshot(page, "cherry-pick-en-confirm.png");
  await dialog
    .getByRole("button", { name: "Confirm cherry-pick" })
    .press("Enter");
  await dialog.getByText("A conflict occurred.", { exact: false }).waitFor();
  await screenshot(page, "cherry-pick-en-conflict.png");
  const created = service.store.list().find(({ id }) => id !== session.id);
  assert.ok(created);
  await dialog.getByRole("button", { name: "Open new session" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(
    (id) => localStorage.getItem("current") === JSON.stringify(id),
    created.id,
  );
  await page
    .getByRole("button", { name: "Git conflicts", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Git conflicts" })
    .getByRole("combobox", { name: "Conflicted file" })
    .waitFor();
  assert.equal(
    await page.getByRole("combobox", { name: "Conflicted file" }).inputValue(),
    "rates.txt",
  );
  assert.equal(gitAt(created.cwd, "rev-parse", "CHERRY_PICK_HEAD"), incoming);
});

test("登録が途中で止まった作業ツリーを画面から復旧できる", async (t) => {
  const fixture = await createCherryPickFixture();
  t.after(fixture.close);
  const { session, service, gitAt, base } = fixture;
  const browser = await launchChromium();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1000, height: 770 },
  });
  await mountApp(page, service, session.id);
  await page
    .getByRole("button", { name: "Git のコミットを比較", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Git のコミットを比較" });
  await dialog
    .getByRole("combobox", { name: "比較先", exact: true })
    .selectOption("refs/heads/incoming");
  await dialog
    .getByRole("button", { name: "親と比較する", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "新規セッションに取り込む", exact: true })
    .click();
  service.store.db.exec(
    "CREATE TRIGGER fail_import BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'registration failed'); END",
  );
  await dialog
    .getByRole("button", { name: "取り込みを確定する", exact: true })
    .click();
  await dialog
    .getByRole("alert")
    .getByText("取り込みを完了できませんでした。", { exact: false })
    .waitFor();
  service.store.db.exec("DROP TRIGGER fail_import");
  const [pending] = service.api.pendingSessions();
  assert.ok(pending);
  const head = gitAt(pending.cwd, "rev-parse", "HEAD");
  assert.notEqual(head, base);
  await dialog
    .getByRole("button", { name: "作成が中断されたセッションを確認" })
    .click();
  const recovery = page
    .getByRole("dialog", { name: "新規セッション" })
    .getByRole("region", { name: "作成が中断されたセッション" });
  await recovery.getByText(pending.cwd, { exact: true }).waitFor();
  await recovery.getByRole("button", { name: "作業ツリーから復旧" }).click();
  await page.waitForFunction(
    (id) => localStorage.getItem("current") === JSON.stringify(id),
    pending.id,
  );
  assert.deepEqual(service.api.pendingSessions(), []);
  assert.equal(gitAt(pending.cwd, "rev-parse", "HEAD"), head);
});
