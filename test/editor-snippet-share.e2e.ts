import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chromium,
  type BrowserContext,
  type Locator,
  type Page,
} from "playwright";
import { Service } from "../src/service.ts";
import { browserSelection } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const profiles = await mkdtemp(join(tmpdir(), "grove-snippet-share-"));
process.env.ADE_WORKTREES = join(profiles, "trees");
const repository = join(profiles, "repo");
const path = "sample.css";
const initial = "/* snippet sharing */\n.\n";
const portable =
  'primary("{{1:value}}", "$CLIPBOARD ${USER} $TM_SELECTED_TEXT"){{0}}';
await mkdir(repository);
await writeFile(join(repository, path), initial);
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repository });
git("init", "-q");
git("add", path);
git(...testGitIdentity, "commit", "-qm", "Initial");

const screenshots = process.env.GROVE_SNIPPET_SHARE_SCREENSHOTS;
const x11Clipboard = process.env.GROVE_SNIPPET_SHARE_X11_CLIPBOARD === "1";
const sourceService = new Service(join(profiles, "source.sqlite"), () => {});
const targetService = new Service(join(profiles, "target.sqlite"), () => {});
const errors: string[] = [];
let sourceBrowser: BrowserContext | undefined;
let targetBrowser: BrowserContext | undefined;

const launchProfile = (name: "source" | "target") =>
  chromium.launchPersistentContext(join(profiles, name), {
    ...browserSelection(process.env.CHROMIUM, process.env.CHROMIUM_CHANNEL),
    headless: !x11Clipboard,
    args: [
      "--allow-file-access-from-files",
      "--disable-gpu",
      ...(x11Clipboard ? ["--ozone-platform=x11"] : []),
    ],
    viewport:
      name === "source"
        ? { width: 1280, height: 800 }
        : { width: 460, height: 720 },
  });

async function connect(
  page: Page,
  service: Service,
  id: string,
  locale: "ja" | "en",
) {
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("invoke", (method: string, ...args: unknown[]) => {
    assert(Object.hasOwn(service.api, method), method);
    const operation: unknown = Reflect.get(service.api, method);
    assert(typeof operation === "function", method);
    return Reflect.apply(operation, service.api, args);
  });
  await page.addInitScript(
    ({ id, path, locale }) => {
      localStorage.setItem("grove.locale", locale);
      if (localStorage.getItem("current") === null) {
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
      }
      window.grove = { invoke: window.invoke, on: () => () => {} };
      const unexpectedRead = () => {
        document.documentElement.dataset.clipboardRead = "true";
        throw new Error("Unexpected programmatic clipboard read");
      };
      Object.defineProperties(navigator.clipboard, {
        read: { value: unexpectedRead },
        readText: { value: unexpectedRead },
      });
    },
    { id, path, locale },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href, {
    waitUntil: "commit",
  });
}

async function openManager(page: Page, locale: "ja" | "en") {
  const name = locale === "ja" ? "定型コード" : "Snippets";
  await page.getByRole("button", { name, exact: true }).click();
  return page.getByRole("region", { name, exact: true });
}

async function register(
  manager: Locator,
  name: string,
  body: string,
  locale: "ja" | "en",
) {
  const japanese = locale === "ja";
  await manager
    .getByRole("button", { name: japanese ? "新規登録" : "New snippet" })
    .click();
  await manager
    .getByRole("textbox", { name: japanese ? "短い名前" : "Short name" })
    .fill(name);
  await manager
    .getByRole("textbox", {
      name: japanese ? "定型コードの本文" : "Snippet body",
    })
    .fill(body);
  await manager
    .getByRole("button", { name: japanese ? "登録する" : "Register snippet" })
    .click();
  await manager
    .getByRole("button", { name: `${japanese ? "編集" : "Edit"} · ${name}` })
    .waitFor();
}

async function screenshot(page: Page, name: string) {
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-${name}.png` });
}

try {
  const sender = await sourceService.api.create(
    repository,
    "送信側のプロファイル",
  );
  const recipient = await targetService.api.create(
    repository,
    "受信側のプロファイル",
  );
  sourceBrowser = await launchProfile("source");
  targetBrowser = await launchProfile("target");
  const source = sourceBrowser.pages()[0] ?? (await sourceBrowser.newPage());
  let target = targetBrowser.pages()[0] ?? (await targetBrowser.newPage());
  await connect(source, sourceService, sender.id, "ja");
  await connect(target, targetService, recipient.id, "en");
  const sourceManager = await openManager(source, "ja");
  await register(sourceManager, "portable", portable, "ja");
  await register(sourceManager, "replace", "incoming replacement", "ja");
  await register(sourceManager, "keep", "incoming alternative", "ja");
  await register(sourceManager, "same", "shared body", "ja");
  await register(sourceManager, "local_only", "source profile only", "ja");
  const share = sourceManager.getByRole("button", { name: "共有する" });
  await share.click();
  const sharing = source.getByRole("dialog", { name: "定型コードを共有" });
  assert(
    await sharing
      .getByRole("checkbox", { name: "keep", exact: true })
      .evaluate((element) => element === document.activeElement),
  );
  for (const name of ["portable", "replace", "keep", "same"])
    await sharing.getByRole("checkbox", { name, exact: true }).check();
  const shared = sharing.getByRole("textbox", { name: "共有用 JSON" });
  await shared.focus();
  assert(
    await shared.evaluate(
      (element) =>
        element instanceof HTMLTextAreaElement &&
        element.selectionStart === 0 &&
        element.selectionEnd === element.value.length,
    ),
  );
  const json = await shared.inputValue();
  assert.deepEqual(JSON.parse(json), {
    format: "grove-snippets",
    version: 1,
    snippets: [
      { name: "keep", body: "incoming alternative" },
      { name: "portable", body: portable },
      { name: "replace", body: "incoming replacement" },
      { name: "same", body: "shared body" },
    ],
  });
  await screenshot(source, "share-ja");
  await shared.press("Control+c");
  await source.keyboard.press("Escape");
  await sharing.waitFor({ state: "hidden" });
  assert(await share.evaluate((element) => element === document.activeElement));
  await sourceManager
    .getByRole("button", { name: "取り込む", exact: true })
    .click();
  const sourceImport = source.getByRole("dialog", {
    name: "定型コードを取り込む",
  });
  const copiedText = sourceImport.getByRole("textbox", { name: "共有用 JSON" });
  await copiedText.press("Control+v");
  assert.equal(await copiedText.inputValue(), json);
  await copiedText.fill("");
  await source.keyboard.press("Escape");
  await sourceImport.waitFor({ state: "hidden" });

  const targetManager = await openManager(target, "en");
  await targetManager.getByText("No snippets yet.").waitFor();
  await register(targetManager, "replace", "local body before review", "en");
  await register(targetManager, "keep", "keep this local body", "en");
  await register(targetManager, "same", "shared body", "en");
  await targetManager
    .getByRole("button", { name: "Import", exact: true })
    .click();
  const importing = target.getByRole("dialog", { name: "Import snippets" });
  const input = importing.getByRole("textbox", { name: "Shareable JSON" });
  await input.waitFor();
  assert(await input.evaluate((element) => element === document.activeElement));
  await target.bringToFront();
  if (!x11Clipboard) {
    // Headless Chromium keeps its clipboard in the browser process.
    await targetBrowser.grantPermissions(["clipboard-write"]);
    await target.evaluate((text) => navigator.clipboard.writeText(text), json);
  }
  await input.press("Control+v");
  assert.equal(await input.inputValue(), json);
  const review = importing.getByRole("button", { name: "Review contents" });
  await review.click();
  await importing
    .getByText("local body before review", { exact: true })
    .waitFor();
  await importing.getByText("incoming replacement", { exact: true }).waitFor();
  await importing.getByText("Already registered (same body)").waitFor();
  const overwrite = importing.getByRole("checkbox", {
    name: "Overwrite replace",
  });
  const keep = importing.getByRole("checkbox", { name: "Overwrite keep" });
  assert.equal(await overwrite.isChecked(), false);
  assert.equal(await keep.isChecked(), false);
  await overwrite.check();
  assert(
    await importing
      .locator("section")
      .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
  );
  await importing
    .getByRole("listitem")
    .filter({ hasText: "local body before review" })
    .evaluate((row) => row.scrollIntoView({ block: "nearest" }));
  await screenshot(target, "review-en-narrow");

  const other = await targetBrowser.newPage();
  await connect(other, targetService, recipient.id, "en");
  const otherManager = await openManager(other, "en");
  await otherManager
    .getByRole("button", { name: "Edit · replace", exact: true })
    .click();
  await otherManager
    .getByRole("textbox", { name: "Snippet body" })
    .fill("other window edit");
  await otherManager.getByRole("button", { name: "Save changes" }).click();
  await otherManager
    .getByRole("button", { name: "Edit · replace", exact: true })
    .waitFor();
  await target.bringToFront();
  const apply = importing.getByRole("button", {
    name: "Apply import",
  });
  await apply.click();
  await importing
    .getByRole("alert")
    .filter({ hasText: "Snippets changed in another window" })
    .waitFor();
  assert.equal(await input.inputValue(), json);
  assert.equal(await overwrite.isChecked(), true);
  assert.equal(await apply.isDisabled(), true);
  await review.click();
  await importing.getByText("other window edit", { exact: true }).waitFor();
  assert.equal(await overwrite.isChecked(), false);
  await overwrite.check();

  await target.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      if (this.transaction.db.name === "grove-code-snippets") {
        IDBObjectStore.prototype.put = put;
        const transaction = this.transaction;
        request.addEventListener("success", () => transaction.abort());
      }
      return request;
    };
  });
  await apply.click();
  await importing
    .getByRole("alert")
    .filter({ hasText: "Couldn't import snippets" })
    .waitFor();
  assert.equal(await input.inputValue(), json);
  assert.equal(await overwrite.isChecked(), true);
  await other.reload({ waitUntil: "commit" });
  await openManager(other, "en");
  await otherManager
    .getByRole("button", { name: "Edit · replace", exact: true })
    .click();
  assert.equal(
    await otherManager
      .getByRole("textbox", { name: "Snippet body" })
      .inputValue(),
    "other window edit",
  );
  await otherManager
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await otherManager
    .getByRole("button", { name: "Edit · replace", exact: true })
    .waitFor();
  assert.equal(
    await otherManager
      .getByRole("button", { name: "Edit · portable", exact: true })
      .count(),
    0,
  );
  await target.bringToFront();
  await apply.click();
  await importing.getByText("Imported 2 snippets.", { exact: true }).waitFor();
  for (const page of [source, target])
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.clipboardRead),
      undefined,
    );
  await targetBrowser.close();
  targetBrowser = await launchProfile("target");
  target = targetBrowser.pages()[0] ?? (await targetBrowser.newPage());
  await connect(target, targetService, recipient.id, "en");
  const restarted = await openManager(target, "en");
  for (const [name, body] of [
    ["keep", "keep this local body"],
    ["replace", "incoming replacement"],
    ["same", "shared body"],
    ["portable", portable],
  ] as const) {
    await restarted
      .getByRole("button", { name: `Edit · ${name}`, exact: true })
      .click();
    assert.equal(
      await restarted
        .getByRole("textbox", { name: "Snippet body" })
        .inputValue(),
      body,
    );
    await restarted
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
  }
  assert.equal(
    await restarted.getByRole("button", { name: /^Edit · / }).count(),
    4,
  );
  await restarted.getByRole("button", { name: "Close", exact: true }).click();
  const lines = target.locator(".grove-code .view-line");
  await lines.nth(1).click();
  await target.keyboard.press("End");
  await target.keyboard.type("portable");
  await target.keyboard.press("Control+Alt+Space");
  await target.getByRole("option", { name: /portable/ }).waitFor();
  await target.keyboard.press("Enter");
  await lines
    .filter({
      hasText: 'primary("value", "$CLIPBOARD ${USER} $TM_SELECTED_TEXT")',
    })
    .waitFor();
  await target.keyboard.press("Control+z");
  await lines.filter({ hasText: /^\.portable$/ }).waitFor();
  assert.equal(await readFile(join(recipient.cwd, path), "utf8"), initial);
  assert.equal(
    await target.evaluate(() => document.documentElement.dataset.clipboardRead),
    undefined,
  );
  assert.deepEqual(errors, []);
  process.stdout.write(
    "別プロファイルへの共有、並行更新と保存失敗、再起動後の展開と Undo を確認しました。\n",
  );
} finally {
  await sourceBrowser?.close();
  await targetBrowser?.close();
  await sourceService.shutdown();
  await targetService.shutdown();
  sourceService.store.db.close();
  targetService.store.db.close();
  await rm(profiles, { recursive: true, force: true });
}
