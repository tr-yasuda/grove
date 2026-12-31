import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import { Service } from "../src/service.ts";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const executable = process.env.GROVE_GOPLS;
if (!executable && process.argv.includes("--if-configured")) {
  process.stdout.write(
    "GROVE_GOPLS が未設定のため、実 gopls のブラウザー試験をスキップしました。\n",
  );
  process.exit(0);
}
assert(executable, "Set GROVE_GOPLS to the full path of an installed gopls");
const scratch = await mkdtemp(join(tmpdir(), "grove-gopls-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repo = join(scratch, "worktree-source");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const source =
  'package sample\n\n// Greeting sounds friendly.\nfunc Greeting() string { return "hello" }\n\nfunc Use() string { return Greeting() }\n' +
  "type Wallet struct {\n\tTax, Total int\n}\n";
const draft = source + "\nfunc Broken() string { return MissingName }\n";
const file = "sample.go";
const deliveryCall = "\treturn driver.Deliver()";
const bikeMethod = 'func (Bike) Deliver() string { return "bike" }';
let currentPage: Page | undefined;

try {
  await mkdir(repo);
  await writeFile(join(repo, file), source);
  await writeFile(
    join(repo, "other.go"),
    [
      "package sample",
      "",
      "func Another() string { return Greeting() }",
      "",
      "type Delivery interface { Deliver() string }",
      "",
      "func Deliver(driver Delivery) string {",
      deliveryCall,
      "}",
      "",
    ].join("\n"),
  );
  await writeFile(
    join(repo, "bike.go"),
    "package sample\n\ntype Bike struct{}\n\n" + bikeMethod + "\n",
  );
  await writeFile(
    join(repo, "van.go"),
    'package sample\n\ntype Van struct{}\n\nfunc (Van) Deliver() string { return "van" }\n' +
      "\ntype Unrelated struct{}\n\nfunc (Unrelated) Deliver() int { return 1 }\n",
  );
  await writeFile(
    join(repo, "go.mod"),
    "module example.test/sample\n\ngo 1.24.0\n",
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");

  const failures: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const session = await service.api.create(repo, locale);
    const page = await browser.newPage({
      viewport: ja ? { width: 1400, height: 820 } : { width: 950, height: 680 },
    });
    currentPage = page;
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => failures.push(error.message));
    let structureText: unknown;
    await page.exposeFunction("invoke", (key: string, ...args: unknown[]) => {
      const snapshot = args[2];
      if (
        key === "languageServerDocumentSymbols" &&
        snapshot &&
        typeof snapshot === "object" &&
        "text" in snapshot
      )
        structureText = snapshot.text;
      return dispatchDesktopRequest(
        {
          ...service.api,
          choose: async () => undefined,
          flushDraftStorage: () => {},
          reloadRenderer: async () => {},
          setDialogLanguage: () => {},
          pluginCatalog: async () => "",
          terminal: async () => {},
          input: () => {},
          terminalDrained: () => {},
        },
        key,
        args,
      );
    });
    await page.addInitScript(
      ({ id, path, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
        Reflect.set(window, "grove", {
          invoke: Reflect.get(window, "invoke"),
          on: () => () => {},
        });
      },
      { id: session.id, path: file, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    const screenshots = process.env.GROVE_LSP_SCREENSHOTS;
    async function screenshot(state: string) {
      if (screenshots)
        await page.screenshot({
          path: `${screenshots}-${locale}-${state}.png`,
        });
    }

    const title = ja ? "言語サーバー" : "Language server";
    const configure = ja ? "言語サーバーを設定" : "Configure language server";
    const review = ja ? "実行内容を確認" : "Review launch";
    const launch = ja ? "標準入出力で起動" : "Launch over stdio";
    const confirmation = ja
      ? "言語サーバーの起動を確認"
      : "Confirm language server launch";
    const stop = ja ? "言語サーバーを停止" : "Stop language server";
    const toolbar = page.getByRole("button", { name: title, exact: true });
    await toolbar.focus();
    await page.keyboard.press("Enter");
    const panel = page.getByRole("region", { name: title, exact: true });
    const configureButton = panel.getByRole("button", { name: configure });
    await configureButton.click();
    let dialog = page.getByRole("dialog", { name: configure });
    const pathLabel = ja
      ? "実行ファイルの絶対パス"
      : "Executable absolute path";
    await dialog.getByRole("textbox", { name: pathLabel }).fill(executable);
    await dialog.getByRole("button", { name: review }).click();
    dialog = page.getByRole("dialog", { name: confirmation });
    await dialog.getByText(session.cwd, { exact: true }).waitFor();
    assert.equal(service.api.languageServerStatus(session.id), undefined);
    await screenshot("confirmation");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await configureButton.click();
    await page.getByRole("textbox", { name: pathLabel }).fill(executable);
    await page.getByRole("button", { name: review }).click();
    await page.getByRole("button", { name: launch }).click();
    await panel
      .getByText(ja ? "接続済み" : "Connected", { exact: true })
      .waitFor();

    const line = page.locator(".gc-file-host .view-line");
    await line.first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(draft.slice(source.length));
    const diagnostic = page.getByRole("button", {
      name: /undefined: MissingName/,
    });
    await diagnostic.waitFor();
    assert.equal(await readFile(join(session.cwd, file), "utf8"), source);
    await screenshot("diagnostics");

    await toolbar.click();
    const structureTitle = ja ? "構造ツリー" : "Structure tree";
    const structure = page.getByRole("region", {
      name: structureTitle,
      exact: true,
    });
    await page
      .getByRole("button", { name: structureTitle, exact: true })
      .click();
    const tree = structure.getByRole("tree");
    const field = tree.getByRole("treeitem", { name: "Total", exact: true });
    await tree.getByRole("treeitem", { name: "Broken", exact: true }).waitFor();
    await field.click();
    assert.equal(await field.getAttribute("aria-level"), "2");
    await field.and(tree.locator('[aria-current="location"]')).waitFor();
    await screenshot("structure");
    await page.keyboard.insertText("Net");
    const changedField = tree.getByRole("treeitem", {
      name: "NetTotal",
      exact: true,
    });
    await changedField.waitFor();
    await line.filter({ hasText: "NetTotal int" }).waitFor();
    assert.equal(await readFile(join(session.cwd, file), "utf8"), source);
    await changedField.click();
    for (const _ of "Net") await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Backspace");
    await field.waitFor();
    assert.equal(structureText, draft);
    await structure
      .getByRole("button", { name: ja ? "閉じる" : "Close" })
      .click();
    await toolbar.click();
    await diagnostic.click();
    const status = service.api.languageServerStatus(session.id);
    assert.equal(status?.state, "connected");
    assert.ok(
      status?.state === "connected" && status.features.includes("hover"),
    );
    await page.keyboard.press("Control+Home");
    for (let count = 0; count < 5; count++)
      await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Home");
    for (let count = 0; count < 29; count++)
      await page.keyboard.press("ArrowRight");

    const useLine = line.filter({ hasText: "func Use()" });
    const word = await useLine.evaluate((row) => {
      let offset = (row.textContent ?? "").indexOf("Greeting") + 2;
      const nodes = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let text = nodes.nextNode(); text; text = nodes.nextNode()) {
        const length = text.textContent?.length ?? 0;
        if (offset >= length) {
          offset -= length;
          continue;
        }
        const range = document.createRange();
        range.setStart(text, offset);
        range.setEnd(text, offset + 1);
        const bounds = range.getBoundingClientRect();
        return {
          x: bounds.x + bounds.width / 2,
          y: bounds.y + bounds.height / 2,
        };
      }
      throw Error("Greeting がエディターに見つかりません");
    });
    await page.mouse.move(word.x, word.y);
    await page
      .locator(".monaco-hover")
      .getByText(/Greeting sounds friendly/)
      .waitFor();
    await screenshot("hover");

    const quick = ja ? "クイックドキュメント" : "Quick documentation";
    await panel.getByRole("button", { name: quick }).click();
    await panel
      .getByLabel(quick)
      .getByText(/Greeting sounds friendly/)
      .waitFor();

    const hierarchy = ja ? "呼び出し階層" : "Call hierarchy";
    await panel.getByRole("button", { name: hierarchy, exact: true }).click();
    const callers = panel.getByRole("region", { name: hierarchy, exact: true });
    await callers
      .getByRole("button", { name: ja ? "Greeting を展開" : "Expand Greeting" })
      .click();
    await callers.getByRole("button", { name: /other\.go:3:32$/ }).click();
    const preview = callers.getByRole("region", {
      name: ja ? "呼び出し行のプレビュー" : "Call line preview",
    });
    assert.equal(await preview.locator("mark").textContent(), "Greeting");
    const another = callers.getByRole("button", {
      name: ja ? "Another を展開" : "Expand Another",
    });
    assert.equal((await another.innerText()).match(/other\.go/g)?.length, 1);
    await screenshot("callers");
    await page.keyboard.press("Escape");
    await callers.waitFor({ state: "hidden" });

    const definition = ja ? "定義を検索" : "Find definition";
    await panel.getByRole("button", { name: definition }).click();
    const definitionResults = panel.getByRole("region", { name: definition });
    await definitionResults
      .getByRole("button", { name: "sample.go:4:6" })
      .waitFor();

    const reference = ja ? "参照を検索" : "Find references";
    await panel.getByRole("button", { name: reference }).click();
    const references = panel.getByRole("region", { name: reference });
    await references.getByRole("button", { name: "other.go:3:32" }).waitFor();
    await screenshot("references");
    await references.getByRole("button", { name: "other.go:3:32" }).click();
    const saveBeforeJump = references.getByRole("alert");
    await saveBeforeJump.waitFor();
    assert.equal(
      await saveBeforeJump.textContent(),
      ja
        ? "編集中のファイルを保存してから、もう一度検索してください。"
        : "Save the current file, then search again.",
    );
    assert.equal(await page.locator(".toast").count(), 0);
    await screenshot("dirty-navigation");

    await line.first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(
      "\nfunc Complete() string { return Gree }\n",
    );
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    const completion = ja ? "補完を表示" : "Show completion";
    await panel.getByRole("button", { name: completion }).click();
    const candidate = page
      .locator(".suggest-widget")
      .getByText("Greeting", { exact: true });
    await candidate.waitFor();
    await screenshot("completion");
    await page.keyboard.press("Enter");
    await line.filter({ hasText: /Complete\(\).*Greeting/ }).waitFor();
    await page.keyboard.insertText("()");
    await line.filter({ hasText: /Complete\(\).*Greeting\(\)/ }).waitFor();
    assert.equal(await readFile(join(session.cwd, file), "utf8"), source);

    await panel.getByRole("button", { name: stop }).click();
    await panel
      .getByText(ja ? "未接続" : "Disconnected", { exact: true })
      .waitFor();
    assert.equal(service.api.languageServerStatus(session.id), undefined);
    await configureButton.click();
    await page.getByRole("button", { name: review }).click();
    await page.getByRole("button", { name: launch }).click();
    await panel
      .getByText(ja ? "接続済み" : "Connected", { exact: true })
      .waitFor();
    assert.notEqual(
      service.api.languageServerStatus(session.id)?.id,
      status?.id,
    );
    await diagnostic.waitFor();
    assert.equal(await readFile(join(session.cwd, file), "utf8"), source);
    await diagnostic.click();
    for (const _ of "MissingName")
      await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.insertText("Greeting()");
    await line.filter({ hasText: /Broken\(\).*Greeting\(\)/ }).waitFor();
    await panel
      .getByText(ja ? "診断 0 件" : "0 diagnostics", { exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: ja ? "保存" : "Save", exact: true })
      .click();
    await page.getByText(ja ? "保存済み" : "Saved", { exact: true }).waitFor();
    assert.equal(
      await readFile(join(session.cwd, file), "utf8"),
      source +
        "\nfunc Broken() string { return Greeting() }\n\nfunc Complete() string { return Greeting() }\n",
    );
    execFileSync("go", ["test", "./..."], {
      cwd: session.cwd,
      env: {
        ...process.env,
        GOENV: "off",
        GOPROXY: "off",
        GOSUMDB: "off",
        GOTOOLCHAIN: "local",
      },
    });
    assert.equal(await readFile(join(repo, file), "utf8"), source);
    await screenshot("saved");
    await line.first().click();
    await page.keyboard.press("Control+Home");
    for (let count = 0; count < 5; count++)
      await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Home");
    for (let count = 0; count < 29; count++)
      await page.keyboard.press("ArrowRight");
    await panel.getByRole("button", { name: reference }).click();
    await references.getByRole("button", { name: "other.go:3:32" }).click();
    await line.filter({ hasText: /Another\(\)/ }).waitFor();
    await screenshot("navigation");
    async function selectMethod(lineNumber: number, methodLine: string) {
      const visibleEditor = await page
        .locator(".gc-file-host .editor-scrollable")
        .boundingBox();
      assert(visibleEditor);
      await page.mouse.click(visibleEditor.x + 100, visibleEditor.y + 40);
      await page.keyboard.press("Control+Home");
      for (let row = 1; row < lineNumber; row++)
        await page.keyboard.press("ArrowDown");
      const column = methodLine.indexOf("Deliver") + 2;
      for (let index = 0; index < column; index++)
        await page.keyboard.press("ArrowRight");
    }
    const implementation = ja ? "実装関係を検索" : "Find implementations";
    const implementations = panel.getByRole("region", { name: implementation });
    await toolbar.click();
    await selectMethod(8, deliveryCall);
    await panel.getByRole("button", { name: implementation }).click();
    const bike = implementations.getByRole("button", { name: "bike.go:5:13" });
    await bike.waitFor();
    assert.deepEqual(
      (await implementations.getByRole("button").allTextContents()).sort(),
      ["bike.go:5:13", "van.go:5:12"],
    );
    await screenshot("implementations");
    await bike.click();
    await line.filter({ hasText: 'return "bike"' }).waitFor();

    await toolbar.click();
    await selectMethod(5, bikeMethod);
    await panel.getByRole("button", { name: implementation }).click();
    const definitionOfInterface = implementations.getByRole("button", {
      name: "other.go:5:27",
    });
    await definitionOfInterface.waitFor();
    await screenshot("implementation-interface");
    await definitionOfInterface.click();
    await line.filter({ hasText: "type Delivery interface" }).waitFor();
    await toolbar.click();
    await panel.getByRole("button", { name: stop }).click();
    await panel
      .getByText(ja ? "未接続" : "Disconnected", { exact: true })
      .waitFor();
    await page.close();
    currentPage = undefined;
  }
  assert.deepEqual(failures, []);
  process.stdout.write(
    "実 gopls とブラウザーで、日英の起動確認、未保存診断、定義、参照、呼び出し元、実装関係、補完、ホバー、停止と再接続を確認しました。\n",
  );
} catch (error) {
  const screenshots = process.env.GROVE_LSP_SCREENSHOTS;
  if (currentPage && screenshots)
    await currentPage
      .screenshot({ path: `${screenshots}-failure.png` })
      .catch(() => {});
  throw error;
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
