import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  writeFileSync(
    join(repository, "日本語", "文言.ts"),
    '// User-facing text\nexport const describe = () => "Hello";\n// Used in the activity view\n',
  );
  writeFileSync(
    join(repository, "日本語", "consumer.js"),
    'import { describe as label } from "./文言.js";\nexport const result = label();\n',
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
      localStorage.setItem("current", JSON.stringify(id));
      localStorage.setItem("editing", "true");
      localStorage.setItem("selected", JSON.stringify("日本語/main.ts"));
    }
    window.grove = { invoke: window.invoke, on: () => () => {} };
  }, session.id);
  await page.goto(new URL("../dist/index.html", import.meta.url).href);
  await page.locator('.grove-code .gc-host[aria-busy="false"]').waitFor();
  await page
    .locator(".grove-code .view-line")
    .getByText("describe", { exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "定義を調べる", exact: true }).click();
  const screenshot = process.env.GROVE_SYMBOL_SCREENSHOTS;
  const definition = page.getByRole("region", { name: "シンボルの検索結果" });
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
  await page.getByRole("button", { name: "参照を調べる", exact: true }).click();
  const references = page.getByRole("region", { name: "シンボルの検索結果" });
  const reference = references.getByRole("listitem").filter({
    has: page.getByText("日本語/consumer.js:2:23", { exact: true }),
  });
  await reference
    .getByText("export const result = label();", { exact: true })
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

  const code = page.locator(".grove-code .view-line");
  await code.getByText("hint", { exact: true }).last().click();
  const findDefinition = page.getByRole("button", {
    name: "定義を調べる",
    exact: true,
  });
  await findDefinition.click();
  await definition
    .getByText("該当する箇所が見つかりませんでした。", { exact: true })
    .waitFor();
  await page.keyboard.press("Escape");
  await definition.waitFor({ state: "hidden" });

  await code.getByText("describe", { exact: true }).last().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("export const draft = describe();");
  await code.getByText("describe", { exact: true }).last().click();
  await findDefinition.click();
  await definition.getByText("日本語/文言.ts:2:14", { exact: true }).waitFor();
  assert.doesNotMatch(
    await service.api.read(session.id, "日本語/main.ts"),
    /const draft/,
  );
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
  if (screenshot) await page.screenshot({ path: `${screenshot}-en.png` });
  await page.keyboard.press("Escape");
  await englishResults.waitFor({ state: "hidden" });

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
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
