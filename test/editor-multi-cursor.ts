import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { Service } from "../src/service.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-multi-cursor-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  const filename = "example.txt";
  const original = ["alpha one", "alpha two", "alpha three", "alphabet four"];
  writeFileSync(join(repository, filename), `${original.join("\n")}\n`);
  const repeatedFilename = "many-occurrences.txt";
  writeFileSync(
    join(repository, repeatedFilename),
    "repeated\n".repeat(10_001),
  );
  const overlapFilename = "overlapping-occurrences.txt";
  writeFileSync(join(repository, overlapFilename), "banana\nana elsewhere\n");
  git("add", filename, repeatedFilename, overlapFilename);
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "複数箇所を編集する");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 820 },
  });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, method), method);
      const operation: unknown = Reflect.get(service.api, method);
      assert(typeof operation === "function", method);
      return Reflect.apply(operation, service.api, args);
    },
  );
  await page.addInitScript(
    ({ sessionId, filename }) => {
      localStorage.setItem("current", JSON.stringify(sessionId));
      localStorage.setItem("editing", "true");
      localStorage.setItem("selected", JSON.stringify(filename));
      window.grove = { invoke: window.invoke, on: () => () => {} };
    },
    { sessionId: session.id, filename },
  );
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  const host = page.locator('.gc-file-host[aria-busy="false"]');
  const code = host.locator(".view-line");
  const toolbar = page.locator(".grove-code");
  const contents = async () =>
    (await code.allTextContents())
      .slice(0, 4)
      .map((line) => line.replaceAll("\xa0", " "));
  await code.first().click();
  await page.keyboard.press("Home");
  await toolbar
    .getByRole("button", { name: "複数カーソル", exact: true })
    .click();
  const addNext = toolbar.getByRole("button", {
    name: "次の一致を追加",
    exact: false,
  });
  await addNext.click();
  await addNext.click();
  const cursorStatus = (message: string) =>
    toolbar.getByRole("status").filter({ hasText: message });
  const count = cursorStatus("カーソル 2 個");
  const screenshots = process.env.GROVE_MULTI_CURSOR_SCREENSHOTS;
  await count.waitFor();
  await page.keyboard.insertText("beta");
  await code.getByText("beta two", { exact: true }).waitFor();
  assert.deepEqual(await contents(), [
    "beta one",
    "beta two",
    "alpha three",
    "alphabet four",
  ]);
  await page.keyboard.press("ControlOrMeta+z");
  await code.getByText("alpha two", { exact: true }).waitFor();
  assert.deepEqual(await contents(), original);
  await code.first().click();
  await page.keyboard.press("Home");
  for (let attempt = 0; attempt < 4; attempt++) await addNext.click();
  await cursorStatus("カーソル 3 個").waitFor();
  if (screenshots) await page.screenshot({ path: `${screenshots}-ja.png` });
  await page.keyboard.insertText("beta");
  await code.getByText("beta three", { exact: true }).waitFor();
  assert.deepEqual(
    await contents(),
    ["beta one", "beta two", "beta three", "alphabet four"],
    "単語の一致を繰り返し追加しても別の単語の一部を置換しない",
  );
  await page.keyboard.press("ControlOrMeta+z");
  await code.getByText("alpha three", { exact: true }).waitFor();
  assert.deepEqual(await contents(), original);
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByTestId("search");
  await search.waitFor();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });

  await page.keyboard.press("Control+Alt+k");
  const commandBinding = page.getByLabel("コマンドパレット", { exact: true });
  await commandBinding.press("ControlOrMeta+Shift+l");
  await page.keyboard.press("Escape");
  await code.first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await page.getByRole("combobox", { name: "コマンドパレット" }).waitFor();
  await page.keyboard.press("Escape");
  await cursorStatus("カーソル 3 個").waitFor({ state: "hidden" });
  const actions = page.getByRole("button", {
    name: "このファイルの操作",
    exact: true,
  });
  await actions.click();
  await page
    .getByRole("searchbox", { name: "ファイルの操作を検索" })
    .fill("Bookmark");
  await toolbar
    .getByRole("button", { name: "複数カーソル", exact: true })
    .waitFor({ state: "hidden" });

  await code.first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ControlOrMeta+d");
  await page.keyboard.press("ControlOrMeta+d");
  await count.waitFor();
  if (screenshots)
    await page.screenshot({ path: screenshots + "-filtered.png" });
  const input = await page.context().newCDPSession(page);
  await input.send("Input.imeSetComposition", {
    text: "へん",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await code.getByText("へん two", { exact: true }).waitFor();
  await host.locator(":focus").dispatchEvent("keydown", {
    key: "Escape",
    code: "Escape",
    keyCode: 27,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  await count.waitFor();
  await input.send("Input.imeSetComposition", {
    text: "変更",
    selectionStart: 2,
    selectionEnd: 2,
  });
  await code.getByText("変更 two", { exact: true }).waitFor();
  assert.deepEqual(await contents(), [
    "変更 one",
    "変更 two",
    "alpha three",
    "alphabet four",
  ]);
  await input.send("Input.imeSetComposition", {
    text: "",
    selectionStart: 0,
    selectionEnd: 0,
  });
  if ((await contents())[1] !== "alpha two")
    await page.keyboard.press("ControlOrMeta+z");
  await code.getByText("alpha two", { exact: true }).waitFor();
  assert.deepEqual(await contents(), original);
  await page.keyboard.press("Escape");
  await count.waitFor({ state: "hidden" });
  await actions.click();

  await code.first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("ControlOrMeta+f");
  const findWidget = host.locator(".find-widget.visible");
  const findField = findWidget.locator("textarea").first();
  await findField.fill("alpha");
  const findInSelection = findWidget.locator(".codicon-find-selection");
  await findInSelection.click();
  assert.equal(await findInSelection.getAttribute("aria-checked"), "true");
  await findField.press("ControlOrMeta+d");
  await count.waitFor({ state: "hidden" });
  await code.first().click({ position: { x: 5, y: 10 } });
  await page.keyboard.press("Home");
  await toolbar.getByRole("button", { name: "すべての一致を選択" }).click();
  await cursorStatus("カーソル 3 個").waitFor();
  await findWidget.locator(".codicon-widget-close").click();
  await page.keyboard.insertText("gamma");
  await code.getByText("gamma three", { exact: true }).waitFor();
  assert.deepEqual(await contents(), [
    "gamma one",
    "gamma two",
    "gamma three",
    "alphabet four",
  ]);
  await page.keyboard.press("ControlOrMeta+z");
  await code.getByText("alpha three", { exact: true }).waitFor();
  assert.deepEqual(await contents(), original);
  await toolbar.getByRole("button", { name: "追加カーソルを解除" }).click();
  await cursorStatus("カーソル 3 個").waitFor({ state: "hidden" });

  await code.nth(1).click();
  await page.keyboard.press("Home");
  await toolbar.getByRole("button", { name: "上の行に追加" }).click();
  await count.waitFor();
  const below =
    process.platform === "darwin"
      ? "Meta+Alt+ArrowDown"
      : "Alt+Shift+ArrowDown";
  await page.keyboard.press(below);
  await cursorStatus("カーソル 3 個").waitFor();
  await page.keyboard.insertText("+");
  await code.getByText("+alpha three", { exact: true }).waitFor();
  const edited = ["+alpha one", "+alpha two", "+alpha three", "alphabet four"];
  assert.deepEqual(await contents(), edited);
  await toolbar.getByRole("button", { name: "保存", exact: true }).click();
  await toolbar.getByText("保存済み", { exact: true }).waitFor();
  assert.equal(
    readFileSync(join(session.cwd, filename), "utf8"),
    `${edited.join("\n")}\n`,
  );
  assert.equal(
    readFileSync(join(repository, filename), "utf8"),
    `${original.join("\n")}\n`,
  );

  await page.keyboard.press("Control+Alt+d");
  await page.getByTestId("change").filter({ hasText: filename }).click();
  const diffLine = page
    .locator(".monaco-diff-editor .modified .view-line")
    .getByText("+alpha two", { exact: true });
  await diffLine.click();
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await page.getByRole("combobox", { name: "コマンドパレット" }).waitFor();
  await page.keyboard.press("Escape");
  await diffLine.click({ position: { x: 3, y: 8 } });
  await page.keyboard.press("ControlOrMeta+k");
  await search.waitFor();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 920, height: 760 });
  await page.keyboard.press("Control+Alt+k");
  await page
    .getByRole("combobox", { name: "言語 / Language" })
    .selectOption("en");
  await toolbar
    .getByRole("button", { name: "Multiple cursors", exact: true })
    .click();
  await code.first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await toolbar.getByRole("button", { name: "Select all matches" }).click();
  await cursorStatus("3 cursors").waitFor();
  if (screenshots)
    await page.screenshot({ path: `${screenshots}-en-narrow.png` });
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(repeatedFilename);
  await page.getByRole("option").filter({ hasText: repeatedFilename }).click();
  await code.getByText("repeated", { exact: true }).first().click();
  await page.keyboard.press("Home");
  await toolbar
    .getByRole("button", { name: "Multiple cursors", exact: true })
    .click();
  await toolbar.getByRole("button", { name: "Select all matches" }).click();
  const limit = cursorStatus("10,000 cursors (limit)");
  await limit.waitFor();
  await page.keyboard.press("Escape");
  await limit.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+Alt+k");
  await page.getByRole("button", { name: "Reset defaults" }).click();
  await page.keyboard.press("Escape");
  await code.getByText("repeated", { exact: true }).first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ControlOrMeta+Shift+l");
  await limit.waitFor();
  const firstVisibleLine = host.locator(".line-numbers").first();
  const lineNumber = await firstVisibleLine.innerText();
  await page.keyboard.press("ControlOrMeta+d");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  assert.equal(
    await firstVisibleLine.innerText(),
    lineNumber,
    "上限到達後は次の一致へスクロールしない",
  );
  await limit.waitFor();
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(overlapFilename);
  await page.getByRole("option").filter({ hasText: overlapFilename }).click();
  const banana = code.getByText("banana", { exact: true });
  for (const keys of [
    ["ControlOrMeta+Shift+l"],
    ["ControlOrMeta+d", "ControlOrMeta+d", "ControlOrMeta+d"],
  ]) {
    await banana.click({ position: { x: 3, y: 8 } });
    await page.keyboard.press("Home");
    for (let column = 0; column < 3; column++)
      await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Shift+End");
    for (const key of keys) await page.keyboard.press(key);
    await cursorStatus("2 cursors").waitFor();
    await page.keyboard.insertText("X");
    await code.getByText("X elsewhere", { exact: true }).waitFor();
    assert.deepEqual(
      (await contents()).slice(0, 2),
      ["banX", "X elsewhere"],
      "重複する一致が元の選択範囲を変えない",
    );
    await page.keyboard.press("ControlOrMeta+z");
    await banana.waitFor();
    await page.keyboard.press("Escape");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  service.store.db.close();
  rmSync(scratch, { force: true, recursive: true });
}
