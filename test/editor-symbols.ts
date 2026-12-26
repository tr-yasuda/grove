import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Dialog } from "playwright";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { Service } from "../src/service.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-editor-symbols-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  mkdirSync(join(repository, "日本語"));
  mkdirSync(join(repository, "tools"));
  for (let index = 0; index < 260; index++)
    writeFileSync(
      join(repository, "tools", `task-${index}.ts`),
      "export {};\n",
    );
  writeFileSync(
    join(repository, "日本語", "main.ts"),
    'import { describe } from "./文言";\nexport const greeting = describe();\nimport { hint } from "@/文言";\nexport const alias = hint();\n',
  );
  const definitionText =
    '// User-facing text\nexport const describe = () => "Hello";\n// Used in the activity view\n';
  writeFileSync(join(repository, "日本語", "文言.ts"), definitionText);
  writeFileSync(
    join(repository, "日本語", "consumer.js"),
    '\ufeffimport { describe as label } from "./文言.js";\r\nexport const result = ("🪴", label());\r\n',
  );
  writeFileSync(
    join(repository, "日本語", "unrelated.ts"),
    '// describe()\nexport const describe = () => "Different symbol";\n',
  );
  symlinkSync("文言.ts", join(repository, "日本語", "unreadable.ts"));
  writeFileSync(
    join(repository, "日本語", "zz-generated.js"),
    `import { describe } from "./文言";\n${" ".repeat(600)}${"describe();".repeat(5000)}\n`,
  );
  const temporaryModelPath = "__grove-symbols-1";
  mkdirSync(join(repository, temporaryModelPath, temporaryModelPath), {
    recursive: true,
  });
  writeFileSync(
    join(repository, temporaryModelPath, "file.ts"),
    'export const shared = "from disk";\n',
  );
  writeFileSync(
    join(repository, temporaryModelPath, temporaryModelPath, "file.ts"),
    'import { shared } from "../file";\nexport const result = shared;\n',
  );
  const cases = join(repository, "cases");
  mkdirSync(cases);
  writeFileSync(
    join(cases, "Widget.ts"),
    'export const value = "uppercase";\n',
  );
  const lowerCaseFile = join(cases, "widget.ts");
  const distinctCasePaths = !existsSync(lowerCaseFile);
  if (distinctCasePaths) {
    writeFileSync(lowerCaseFile, 'export const value = "lowercase";\n');
    writeFileSync(
      join(cases, "widget.js"),
      'export const value = "fallback";\n',
    );
    writeFileSync(
      join(cases, "main.ts"),
      'import { value as uppercase } from "./Widget";\nimport { value as lowercase } from "./widget";\nexport const useBoth = [uppercase, lowercase];\n',
    );
    const directories = join(repository, "directory-cases");
    mkdirSync(join(directories, "dir"), { recursive: true });
    mkdirSync(join(directories, "Dir"));
    writeFileSync(
      join(directories, "dir", "first.ts"),
      'export { value as first } from "./shared";\n',
    );
    writeFileSync(
      join(directories, "dir", "shared.ts"),
      'export const value = "lowercase directory";\n',
    );
    writeFileSync(
      join(directories, "Dir", "second.ts"),
      'export { value as second } from "./shared";\n',
    );
    writeFileSync(
      join(directories, "Dir", "shared.js"),
      'export const value = "uppercase directory";\n',
    );
    writeFileSync(
      join(directories, "main.ts"),
      'import { first } from "./dir/first";\nimport { second } from "./Dir/second";\nexport const useBoth = [first, second];\n',
    );
  }
  writeFileSync(
    join(repository, "日本語", "long.ts"),
    `const distantMatch = 1;\nexport const number = ${" ".repeat(12000)}distantMatch;\n`,
  );
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "文言を調べる");
  const other = await service.api.create(repository, "別の文言を調べる");
  writeFileSync(
    join(other.cwd, "日本語", "文言.ts"),
    '// Separate worktree\n// Alternate greeting\nexport const describe = () => "Good morning";\n',
  );
  const page = await browser.newPage({
    viewport: { width: 1360, height: 800 },
  });
  page.setDefaultTimeout(8_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let delayedRead:
    | {
        started: ReturnType<typeof deferred<void>>;
        resume: ReturnType<typeof deferred<void>>;
      }
    | undefined;
  await page.exposeFunction(
    "invoke",
    async (method: string, ...args: unknown[]) => {
      assert(Object.hasOwn(service.api, method), method);
      const operation: unknown = Reflect.get(service.api, method);
      assert(typeof operation === "function", method);
      const wait = delayedRead;
      if (
        wait &&
        method === "read" &&
        args[0] === session.id &&
        args[1] === "日本語/consumer.js"
      ) {
        wait.started.resolve();
        await wait.resume.promise;
      }
      return Reflect.apply(operation, service.api, args);
    },
  );
  await page.addInitScript((id) => {
    if (localStorage.getItem("current") === null) {
      localStorage.setItem(
        "bindings",
        JSON.stringify({ Commands: "Ctrl+Shift+O" }),
      );
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("editing", "true");
      localStorage.setItem(
        "selected",
        JSON.stringify("__grove-symbols-1/__grove-symbols-1/file.ts"),
      );
    }
    window.grove = { invoke: window.invoke, on: () => () => {} };
  }, session.id);
  async function openSource(path: string) {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page.getByTestId("search").fill(path);
    await page
      .locator(".palette .selected")
      .filter({ hasText: path })
      .waitFor();
    await page.keyboard.press("Enter");
    await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
  }
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
  const code = page.locator(".grove-code .view-line");
  const definition = page.getByRole("region", { name: "シンボルの検索結果" });
  const findDefinition = page.getByRole("button", {
    name: "定義を調べる",
    exact: true,
  });
  await code.getByText("shared", { exact: true }).last().click();
  await findDefinition.click();
  await definition
    .getByText("__grove-symbols-1/file.ts:1:14", { exact: true })
    .waitFor();
  async function openLongMatch() {
    await page.keyboard.press("Shift");
    await page.keyboard.press("Shift");
    await page.getByRole("button", { name: "作業ツリー内を検索" }).click();
    const search = page.getByRole("combobox", { name: "本文を検索" });
    await search.fill("distantMatch");
    await search.press("Enter");
    await page.getByRole("option").filter({ hasText: "2 行" }).click();
    await page
      .getByText("エディターの表示範囲外の一致", { exact: false })
      .waitFor();
    await page
      .locator(".gc-host :focus")
      .first()
      .waitFor({ state: "attached" });
  }
  await openLongMatch();
  await findDefinition.click();
  const jumpToStart = definition.getByRole("button", {
    name: "日本語/long.ts:1:7 の行へ移動",
  });
  await jumpToStart.click();
  assert.equal(
    await page
      .getByText("エディターの表示範囲外の一致", { exact: false })
      .count(),
    0,
  );
  await findDefinition.click();
  await jumpToStart.waitFor();
  await openLongMatch();
  assert.equal(await definition.count(), 0);
  await openSource("日本語/main.ts");
  await page
    .locator(".grove-code .view-line")
    .getByText("describe", { exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "定義を調べる", exact: true }).click();
  const screenshot = process.env.GROVE_SYMBOL_SCREENSHOTS;
  await definition.getByText("検索範囲 · 日本語/", { exact: true }).waitFor();
  await definition
    .getByText("読み込めなかった 1 ファイルを省いて表示しています。", {
      exact: true,
    })
    .waitFor();
  await definition.getByText("日本語/文言.ts:2:14", { exact: true }).waitFor();
  await definition
    .getByText('export const describe = () => "Hello";', { exact: true })
    .waitFor();
  await definition.getByText("// User-facing text", { exact: true }).waitFor();
  await definition
    .getByText("// Used in the activity view", { exact: true })
    .waitFor();
  if (screenshot) {
    await page.screenshot({ path: `${screenshot}-ja-wide.png` });
    await page.setViewportSize({ width: 1020, height: 660 });
    await page.screenshot({ path: `${screenshot}-ja.png` });
    await page.setViewportSize({ width: 1360, height: 800 });
  }
  const openDefinition = definition.getByRole("button", {
    name: "日本語/文言.ts:2:14 の行へ移動",
    exact: true,
  });
  await openDefinition.focus();
  await page.keyboard.press("Enter");
  await definition.waitFor({ state: "hidden" });
  await code
    .filter({ hasText: 'export const describe = () => "Hello";' })
    .waitFor();
  await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
  await page
    .locator(".gc-file-host :focus")
    .first()
    .waitFor({ state: "attached" });
  if (screenshot)
    await page.screenshot({ path: `${screenshot}-ja-opened.png` });
  await page.keyboard.insertText("jumped_");
  await code.getByText("jumped_describe", { exact: true }).waitFor();
  await page.keyboard.press("Control+z");
  await code
    .getByText("jumped_describe", { exact: true })
    .waitFor({ state: "hidden" });
  await openSource("日本語/main.ts");
  await code.getByText("describe", { exact: true }).last().click();
  const findReferences = page.getByRole("button", {
    name: "参照を調べる",
    exact: true,
  });
  await findReferences.click();
  const references = page.getByRole("region", { name: "シンボルの検索結果" });
  const reference = references.getByRole("listitem").filter({
    has: page.getByText("日本語/consumer.js:2:30", { exact: true }),
  });
  await reference
    .getByText('export const result = ("🪴", label());', { exact: true })
    .waitFor();
  assert.equal(await references.getByText(/unrelated\.ts/).count(), 0);
  assert.equal(await references.getByRole("listitem").count(), 100);
  assert.ok((await references.innerText()).length < 65_000);
  const generatedUse = references.getByRole("listitem").filter({
    has: page.getByText("日本語/zz-generated.js:2:601", { exact: true }),
  });
  assert.equal(await generatedUse.locator("mark").innerText(), "describe");
  const jump = references.getByRole("button", {
    name: "日本語/main.ts:2:25 の行へ移動",
    exact: true,
  });
  await jump.focus();
  await page.keyboard.press("Enter");
  await references.waitFor({ state: "hidden" });
  await page.keyboard.insertText("current_");
  await page
    .locator(".grove-code .view-line")
    .getByText("current_describe", { exact: true })
    .waitFor();
  await page.keyboard.press("Control+z");
  await page
    .locator(".grove-code .view-line")
    .getByText("current_describe", { exact: true })
    .waitFor({ state: "hidden" });

  await findReferences.click();
  await references
    .getByRole("button", {
      name: "日本語/consumer.js:2:30 の行へ移動",
      exact: true,
    })
    .click();
  await references.waitFor({ state: "hidden" });
  await code.getByText("label", { exact: true }).last().waitFor();
  await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
  await page
    .locator(".gc-file-host :focus")
    .first()
    .waitFor({ state: "attached" });
  await page.keyboard.insertText("jumped_");
  await code.getByText("jumped_label", { exact: true }).waitFor();
  await page.keyboard.press("Control+z");
  await code
    .getByText("jumped_label", { exact: true })
    .waitFor({ state: "hidden" });
  await openSource("日本語/main.ts");

  await code.getByText("hint", { exact: true }).last().click();
  await findDefinition.click();
  await definition
    .getByText("該当する箇所が見つかりませんでした。", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await definition.waitFor({ state: "hidden" });

  await code.getByText("describe", { exact: true }).last().click();
  await findDefinition.click();
  await openDefinition.waitFor();
  const definitionPath = join(session.cwd, "日本語", "文言.ts");
  writeFileSync(definitionPath, `// New line\n${definitionText}`);
  await openDefinition.click();
  await page
    .getByRole("button", {
      name: /ファイルが変更されたか、行が存在しません。再検索してください。/,
    })
    .waitFor();
  await code.getByText("greeting", { exact: true }).waitFor();
  await definition.getByText("日本語/文言.ts:2:14", { exact: true }).waitFor();
  await findDefinition.click();
  const movedDefinition = definition.getByRole("button", {
    name: "日本語/文言.ts:3:14 の行へ移動",
    exact: true,
  });
  await movedDefinition.waitFor();
  await page.keyboard.press("Escape");
  await definition.waitFor({ state: "hidden" });

  const restoreDraftWrites = await page.evaluateHandle(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      ...args: Parameters<typeof put>
    ) {
      if (this.transaction.db.name === "grove-recovery")
        throw new DOMException(
          "テストで下書きの容量を超えました",
          "QuotaExceededError",
        );
      return put.apply(this, args);
    };
    return () => {
      IDBObjectStore.prototype.put = put;
    };
  });
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("export const kept = describe();\n");
  await page.getByText(/テストで下書きの容量を超えました/).waitFor();
  await code.getByText("describe", { exact: true }).last().click();
  await findDefinition.click();
  let confirmationShown = false;
  const changeDestinationDuringConfirmation = async (dialog: Dialog) => {
    confirmationShown = true;
    writeFileSync(
      definitionPath,
      `// Changed while confirming\n// Another line\n${definitionText}`,
    );
    await dialog.accept();
  };
  page.on("dialog", changeDestinationDuringConfirmation);
  try {
    await movedDefinition.click();
    await page
      .getByRole("button", {
        name: /編集中のファイルを保存してから、もう一度検索してください。/,
      })
      .waitFor();
  } finally {
    page.off("dialog", changeDestinationDuringConfirmation);
    await restoreDraftWrites.evaluate((restore) => restore());
    await restoreDraftWrites.dispose();
  }
  assert.equal(confirmationShown, false);
  await code.getByText("kept", { exact: true }).waitFor();
  if (screenshot)
    await page.screenshot({ path: `${screenshot}-ja-unsaved.png` });
  await findReferences.click();
  await jump.click();
  await references.waitFor({ state: "hidden" });
  await code.getByText("kept", { exact: true }).waitFor();
  assert.doesNotMatch(
    await service.api.read(session.id, "日本語/main.ts"),
    /const kept/,
  );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("保存済み", { exact: true }).waitFor();
  assert.match(
    await service.api.read(session.id, "日本語/main.ts"),
    /const kept/,
  );
  await code.getByText("describe", { exact: true }).last().click();
  await findDefinition.click();
  await movedDefinition.click();
  await definition.waitFor({ state: "hidden" });
  await code.getByText("// New line", { exact: true }).waitFor();

  await openSource("日本語/main.ts");
  await code.getByText("describe", { exact: true }).last().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("export const draft = describe();");
  await code.getByText("describe", { exact: true }).last().click();
  const held = { started: deferred<void>(), resume: deferred<void>() };
  delayedRead = held;
  await findDefinition.click();
  await Promise.race([
    held.started.promise,
    new Promise<never>((_, reject) => {
      setTimeout(
        () => reject(new Error("検索のファイル読み込みが始まりませんでした。")),
        8_000,
      ).unref();
    }),
  ]);
  await definition.getByText("検索中…", { exact: true }).waitFor();
  const sessions = page.getByRole("region", { name: "セッション一覧" });
  page.once("dialog", (dialog) => dialog.accept());
  await sessions.getByRole("button", { name: /^別の文言を調べる/ }).click();
  await definition.waitFor({ state: "hidden" });
  delayedRead = undefined;
  held.resume.resolve();
  await page.getByRole("button", { name: "ファイル", exact: true }).click();
  await page.getByTitle("日本語/", { exact: true }).click();
  await page.getByTitle("日本語/main.ts", { exact: true }).click();
  await code.getByText("describe", { exact: true }).last().click();
  await findDefinition.click();
  await definition.getByText("日本語/文言.ts:3:14", { exact: true }).waitFor();
  await definition
    .getByText('export const describe = () => "Good morning";', { exact: true })
    .waitFor();
  assert.equal(await definition.getByText(/=> "Hello"/).count(), 0);

  await page.getByTestId("settings").click();
  await page.getByLabel("言語 / Language", { exact: true }).selectOption("en");
  await page.setViewportSize({ width: 1020, height: 660 });
  await page
    .getByRole("button", { name: "Find definition", exact: true })
    .waitFor();
  await code.getByText("describe", { exact: true }).last().click();
  await page
    .getByRole("button", { name: "Find definition", exact: true })
    .focus();
  await page.keyboard.press("Enter");
  const englishResults = page.getByRole("region", { name: "Symbol results" });
  await englishResults
    .getByText("日本語/文言.ts:3:14", { exact: true })
    .waitFor();
  assert.equal(
    await englishResults.evaluate((panel) => document.activeElement === panel),
    true,
  );
  const toolbarBounds = await page.locator(".grove-code .gc-bar").boundingBox();
  const saveBounds = await page
    .getByRole("button", { name: "Save", exact: true })
    .boundingBox();
  assert.ok(
    toolbarBounds &&
      saveBounds &&
      saveBounds.x + saveBounds.width <= toolbarBounds.x + toolbarBounds.width,
    "Save ボタン全体がツールバー内に見える",
  );
  if (screenshot) await page.screenshot({ path: `${screenshot}-en.png` });
  await englishResults
    .getByRole("button", { name: "Go to 日本語/文言.ts:3:14", exact: true })
    .click();
  await englishResults.waitFor({ state: "hidden" });
  await code
    .filter({ hasText: 'export const describe = () => "Good morning";' })
    .waitFor();
  if (screenshot)
    await page.screenshot({ path: `${screenshot}-en-opened.png` });

  if (distinctCasePaths) {
    await openSource("cases/main.ts");
    await code.getByText("lowercase", { exact: true }).last().click();
    const caseWarning = englishResults
      .getByRole("status")
      .filter({ hasNotText: "Searching…" });
    for (const name of ["Find definition", "Find references"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await caseWarning.waitFor();
      assert.equal(
        await englishResults.getByRole("listitem").count(),
        0,
        await englishResults.innerText(),
      );
      await caseWarning
        .getByText(
          "Results exclude 2 files with case conflicts in their paths.",
          { exact: true },
        )
        .waitFor();
    }
    if (screenshot) await page.screenshot({ path: `${screenshot}-case.png` });
    await code.getByText("useBoth", { exact: true }).click();
    await page
      .getByRole("button", { name: "Find definition", exact: true })
      .click();
    await englishResults
      .getByText("cases/main.ts:3:14", { exact: true })
      .waitFor();
    await page.keyboard.press("Escape");
    await englishResults.waitFor({ state: "hidden" });

    await page.getByTitle("cases/Widget.ts", { exact: true }).click();
    await code.getByText("value", { exact: true }).click();
    await page
      .getByRole("button", { name: "Find definition", exact: true })
      .click();
    await englishResults
      .getByText(
        "The current file or a parent directory has a name that differs only by letter case. Cannot search this file.",
        { exact: true },
      )
      .waitFor();
    assert.equal(await englishResults.getByRole("listitem").count(), 0);

    await openSource("directory-cases/main.ts");
    await code.getByText("second", { exact: true }).last().click();
    for (const name of ["Find definition", "Find references"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await caseWarning
        .getByText(
          "Results exclude 4 files with case conflicts in their paths.",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await englishResults.getByRole("listitem").count(),
        0,
        await englishResults.innerText(),
      );
    }
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-directory-case.png` });

    await code.getByText("useBoth", { exact: true }).click();
    await page
      .getByRole("button", { name: "Find definition", exact: true })
      .click();
    await englishResults
      .getByText("directory-cases/main.ts:3:14", { exact: true })
      .waitFor();

    await openSource("directory-cases/Dir/second.ts");
    await code.getByText("second", { exact: true }).click();
    await page
      .getByRole("button", { name: "Find definition", exact: true })
      .click();
    await englishResults
      .getByText(
        "The current file or a parent directory has a name that differs only by letter case. Cannot search this file.",
        { exact: true },
      )
      .waitFor();
    assert.equal(await englishResults.getByRole("listitem").count(), 0);
  }

  await page
    .getByRole("region", { name: "Session list" })
    .getByRole("button", { name: /^文言を調べる/ })
    .click();
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await page.getByTitle("日本語/", { exact: true }).click();
  await page.getByTitle("日本語/main.ts", { exact: true }).click();
  await page.getByRole("button", { name: "Restore draft" }).click();
  await code.getByText("draft", { exact: true }).waitFor();
  assert.doesNotMatch(
    await service.api.read(session.id, "日本語/main.ts"),
    /const draft/,
  );
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await code.getByText("draft", { exact: true }).click();
  await page.keyboard.press(modifier + "+f");
  await page
    .locator(".gc-file-host .find-widget :focus")
    .first()
    .waitFor({ state: "attached" });
  await page.keyboard.press(modifier + "+Shift+O");
  await page.getByRole("combobox", { name: "Command palette" }).waitFor();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
