import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { waitWithin } from "./fixtures/waitWithin.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const profile = await mkdtemp(join(tmpdir(), "grove-scratch-transform-"));
process.env.ADE_WORKTREES = join(profile, "trees");
const repository = join(profile, "repo");
const path = "message.txt";
const initial = "prefix blue suffix\nsecond blue\n";
await mkdir(repository);
await writeFile(join(repository, path), initial);
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repository });
git("init", "-q");
git("add", ".");
git(...testGitIdentity, "commit", "-qm", "Initial");
const service = new Service(join(profile, "grove.sqlite"), () => {});
const browser = await launchChromium();
const screenshots = process.env.GROVE_SCRATCH_TRANSFORM_SCREENSHOTS;
const scratchName = "大文字で囲む";

try {
  const session = await service.api.create(repository, "スクラッチ計算");
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  async function connect(target: Page, locale: "ja" | "en" = "ja") {
    target.setDefaultTimeout(8_000);
    await target.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        assert(Object.hasOwn(service.api, method), method);
        const operation: unknown = Reflect.get(service.api, method);
        assert(typeof operation === "function", method);
        return Reflect.apply(operation, service.api, args);
      },
    );
    await target.addInitScript(
      ({ id, path, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
        window.grove = { invoke: window.invoke, on: () => () => {} };
      },
      { id: session.id, path, locale },
    );
    await target.goto(new URL("../dist/index.html", import.meta.url).href);
  }
  let loggedInput = false;
  page.on("console", (message) => {
    if (message.text() === "green") loggedInput = true;
  });
  await connect(page);
  await page.locator('.gc-file-host[aria-busy="false"]').waitFor();

  await page.getByRole("button", { name: "スクラッチ", exact: true }).click();
  const notes = page.getByRole("dialog", { name: "スクラッチ", exact: true });
  await notes.getByRole("button", { name: "新規スクラッチ" }).click();
  await notes
    .getByRole("textbox", { name: "名前", exact: true })
    .fill(scratchName);
  await notes
    .getByRole("combobox", { name: "言語", exact: true })
    .selectOption("javascript");
  await notes.locator(".monaco-editor .view-lines").click();
  await page.keyboard.insertText(
    'const activate = (value) => value.toUpperCase(); function calculate(value) { console.log(value); return "<b>" + activate(value) + "</b>"; }',
  );
  await notes.getByRole("button", { name: "保存", exact: true }).click();
  await notes.getByText("保存済み", { exact: true }).waitFor();
  await notes
    .locator("section")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();

  const file = page.locator(".grove-code");
  const lines = file.locator(".view-line");
  async function verifyText(expected: string) {
    await page.waitForFunction(
      (value) =>
        Array.from(
          document.querySelectorAll(".grove-code .view-line"),
          (line) => line.textContent,
        )
          .join("\n")
          .replaceAll("\u00a0", " ") === value,
      expected,
    );
  }
  const calculate = page.getByRole("button", {
    name: "スクラッチで計算",
    exact: true,
  });
  async function selectBlue() {
    await lines.first().click();
    await page.keyboard.press("Home");
    for (let index = 0; index < 7; index++)
      await page.keyboard.press("ArrowRight");
    for (let index = 0; index < 4; index++)
      await page.keyboard.press("Shift+ArrowRight");
  }
  await selectBlue();
  await calculate.click({ timeout: 3_000 });
  const dialog = page.getByRole("dialog", {
    name: "スクラッチで計算",
    exact: true,
  });
  const run = dialog.getByRole("button", { name: "計算する", exact: true });
  const apply = dialog.getByRole("button", { name: "置き換える", exact: true });
  const result = dialog.getByRole("textbox", { name: "計算結果" });
  assert.equal(
    await dialog.getByRole("textbox", { name: "渡す値" }).inputValue(),
    "blue",
  );
  assert(await run.isDisabled());
  await dialog
    .getByRole("combobox", { name: "JavaScript スクラッチ" })
    .selectOption({ label: scratchName });
  assert.equal(await result.count(), 0);
  assert.equal(await page.locator('iframe[src="./plugin.html"]').count(), 0);
  await run.click();
  assert.equal(await result.inputValue(), "<b>BLUE</b>");
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-ja-preview.png` });
  assert.equal(await dialog.locator("b").count(), 0);
  await verifyText(initial);
  await apply.click();
  await dialog.waitFor({ state: "hidden" });
  const transformed = "prefix <b>BLUE</b> suffix\nsecond blue\n";
  await verifyText(transformed);
  assert.equal(await readFile(join(session.cwd, path), "utf8"), initial);
  await file.locator(".monaco-editor.focused").waitFor();
  const saved = page.getByText("保存済み", { exact: true });
  await page.keyboard.press("Control+s");
  await saved.waitFor();
  assert.equal(await readFile(join(session.cwd, path), "utf8"), transformed);
  await page.keyboard.press("Control+z");
  await verifyText(initial);
  await page.keyboard.press("Control+s");
  await saved.waitFor();
  assert.equal(await readFile(join(session.cwd, path), "utf8"), initial);

  await page.getByRole("button", { name: "スクラッチ", exact: true }).click();
  await notes
    .getByRole("combobox", { name: "スクラッチ一覧" })
    .selectOption({ label: scratchName });
  await notes
    .getByRole("button", { name: "スクラッチで計算", exact: true })
    .click({ timeout: 3_000 });
  await dialog.getByRole("textbox", { name: "渡す値" }).fill("green");
  await run.click();
  assert.equal(await result.inputValue(), "<b>GREEN</b>");
  assert.equal(loggedInput, false);
  await page.context().grantPermissions(["clipboard-read"]);
  await dialog.getByRole("button", { name: "結果を選択", exact: true }).click();
  assert(
    await result.evaluate(
      (element) =>
        element instanceof HTMLTextAreaElement &&
        element === document.activeElement &&
        element.selectionStart === 0 &&
        element.selectionEnd === element.value.length,
    ),
  );
  await page.keyboard.press("Control+c");
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "<b>GREEN</b>",
  );
  await dialog.getByRole("textbox", { name: "渡す値" }).fill("red");
  assert.equal(await result.count(), 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(
    await notes
      .getByRole("button", { name: "スクラッチで計算", exact: true })
      .evaluate((button) => button === document.activeElement),
  );
  assert(await notes.getByText("保存済み", { exact: true }).isVisible());
  await notes
    .locator("section")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
  await verifyText(initial);

  await page.getByRole("button", { name: "定型コード", exact: true }).click();
  const snippets = page.getByRole("region", {
    name: "定型コード",
    exact: true,
  });
  await snippets.getByRole("button", { name: "新規登録" }).click();
  await snippets.getByRole("textbox", { name: "短い名前" }).fill("template");
  await snippets
    .getByRole("textbox", { name: "定型コードの本文" })
    .fill("({{1}} / {{1}}, {{2:next}}){{0}}");
  await snippets.getByRole("button", { name: "登録する" }).click();
  await snippets.getByRole("button", { name: "編集 · template" }).waitFor();
  await snippets.getByRole("button", { name: "閉じる", exact: true }).click();
  await lines.nth(2).click();
  await page.keyboard.type("template");
  await page.keyboard.press("Control+Alt+Space");
  await page.getByRole("option", { name: /template/ }).waitFor();
  await page.keyboard.press("Enter");
  await verifyText(initial + "( / , next)");
  await page
    .getByRole("button", { name: "スクラッチで計算", exact: true })
    .click();
  await dialog.waitFor({ timeout: 3_000 });
  assert.equal(
    await dialog.getByRole("textbox", { name: "渡す値" }).inputValue(),
    "",
  );
  await dialog
    .getByRole("combobox", { name: "JavaScript スクラッチ" })
    .selectOption({ label: scratchName });
  await run.click();
  assert.equal(await result.inputValue(), "<b></b>");
  await apply.click();
  await dialog.waitFor({ state: "hidden" });
  await verifyText(initial + "(<b></b> / <b></b>, next)");
  await file.locator(".monaco-editor.focused").waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("次");
  const expanded = initial + "(<b></b> / <b></b>, 次)";
  await verifyText(expanded);

  await selectBlue();
  await calculate.click();
  await dialog
    .getByRole("combobox", { name: "JavaScript スクラッチ" })
    .selectOption({ label: scratchName });
  await run.click();
  assert.equal(await result.inputValue(), "<b>BLUE</b>");

  const other = await context.newPage();
  await connect(other);
  await other.getByRole("button", { name: "スクラッチ", exact: true }).click();
  const otherNotes = other.getByRole("dialog", {
    name: "スクラッチ",
    exact: true,
  });
  await otherNotes
    .getByRole("combobox", { name: "スクラッチ一覧" })
    .selectOption({ label: scratchName });
  await otherNotes.locator(".monaco-editor .view-lines").click();
  await other.keyboard.press("Control+a");
  await other.keyboard.insertText(
    'function calculate(value) { return "[" + value + "]"; }',
  );
  await otherNotes.getByRole("button", { name: "保存", exact: true }).click();
  await otherNotes.getByText("保存済み", { exact: true }).waitFor();
  await apply.click();
  await dialog
    .getByRole("alert")
    .filter({ hasText: "スクラッチの保存版が変わりました" })
    .waitFor({ timeout: 3_000 });
  assert.equal(await apply.count(), 0);
  await verifyText(expanded);

  const english = await context.newPage();
  await english.setViewportSize({ width: 460, height: 720 });
  await connect(english, "en");
  await english
    .getByRole("button", { name: "Scratch notes", exact: true })
    .click();
  const englishNotes = english.getByRole("dialog", {
    name: "Scratch notes",
    exact: true,
  });
  await englishNotes
    .getByRole("combobox", { name: "Scratch notes list" })
    .selectOption({ label: scratchName });
  await englishNotes
    .getByRole("button", { name: "Calculate with scratch", exact: true })
    .click();
  const englishCalculation = english.getByRole("dialog", {
    name: "Calculate with scratch",
  });
  await englishCalculation
    .getByRole("textbox", { name: "Input value" })
    .fill("green tea");
  await englishCalculation
    .getByRole("button", { name: "Calculate", exact: true })
    .click();
  assert.equal(
    await englishCalculation
      .getByRole("textbox", { name: "Result" })
      .inputValue(),
    "[green tea]",
  );
  assert(
    await englishCalculation
      .locator("section")
      .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
  );
  if (screenshots)
    await english.screenshot({ path: `${screenshots}-en-narrow.png` });
  await english.close();

  await otherNotes.locator(".monaco-editor .view-lines").click();
  await other.keyboard.press("Control+a");
  await other.keyboard.insertText(
    "function calculate() { return new Promise(() => {}); }",
  );
  await otherNotes.getByRole("button", { name: "保存", exact: true }).click();
  await otherNotes.getByText("保存済み", { exact: true }).waitFor();
  await otherNotes
    .getByRole("button", { name: "スクラッチで計算", exact: true })
    .click();
  const waiting = other.getByRole("dialog", { name: "スクラッチで計算" });
  const targets = await browser.newBrowserCDPSession();
  const started = deferred<string>();
  const retired = deferred<string>();
  const workers = new Set<string>();
  await targets.send("Target.setDiscoverTargets", { discover: true });
  const existing = new Set(
    (await targets.send("Target.getTargets")).targetInfos.map(
      ({ targetId }) => targetId,
    ),
  );
  targets.on("Target.targetCreated", ({ targetInfo }) => {
    if (targetInfo.type !== "worker" || existing.has(targetInfo.targetId))
      return;
    workers.add(targetInfo.targetId);
    started.resolve(targetInfo.targetId);
  });
  targets.on("Target.targetDestroyed", ({ targetId }) => {
    if (workers.delete(targetId)) retired.resolve(targetId);
  });
  await waiting.getByRole("button", { name: "計算する", exact: true }).click();
  const startedId = await waitWithin(
    started.promise,
    3_000,
    "計算用 Worker を起動できませんでした。",
  );
  await waiting
    .getByRole("alert")
    .filter({ hasText: "計算が制限時間を超えました。" })
    .waitFor();
  assert.equal(
    await waitWithin(retired.promise, 3_000, "計算用 Worker が残っています。"),
    startedId,
  );
  assert.equal(await other.locator('iframe[src="./plugin.html"]').count(), 0);
  await targets.detach();
  await other.close();
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(profile, { recursive: true, force: true });
}
