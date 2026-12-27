import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { installPrettierFixture } from "./fixtures/editorPrettier.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-prettier-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
const path = "src/example.js";
const largePath = "src/large.js";
const longFile = `${"\r\n".repeat(65_000)}const many={ value:1 };\r\n`;
const lineBoundaryFixtures = [
  {
    path: "src/leading-blank.js",
    before: "\nconst a=1",
    after: "const a = 1\n",
  },
  {
    path: "src/trailing-blanks.js",
    before: "const s = `hello\n\nworld`\n\n\n",
    after: "const s = `hello\n\nworld`\n",
  },
];
const saved =
  "\uFEFF// keep before\r\nconst saved={ key:  1 };\r\n// keep middle\r\n";
const draft = "const draft={ value:  2 };\r\n// keep after";
const formattedDraft = /const\s+draft\s*=\s*\{\s*value:\s*2\s*\}/;
const config = "prettier.config.mjs";
const screenshot = process.env.GROVE_PRETTIER_SCREENSHOTS;
try {
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, path), saved);
  await writeFile(join(repository, largePath), longFile);
  for (const fixture of lineBoundaryFixtures)
    await writeFile(join(repository, fixture.path), fixture.before);
  await writeFile(join(repository, ".gitignore"), "/node_modules/\n");
  await writeFile(
    join(repository, config),
    "console.log('this is configuration output'); export default { semi: false, endOfLine: 'lf' };\n",
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const other = await service.api.create(repository, "別の整形の作業ツリー");
  const handlers = {
    ...service.api,
    choose: async () => undefined,
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
  };
  const entrypoint = new URL("../dist/index.html", import.meta.url).href;
  const errors: string[] = [];

  for (const language of ["ja", "en"] as const) {
    const ja = language === "ja";
    const session = await service.api.create(
      repository,
      ja ? "整形の作業ツリー" : "Formatting worktree",
    );
    const diskFile = join(session.cwd, path);
    const page = await browser.newPage({
      viewport: ja ? { width: 1400, height: 800 } : { width: 850, height: 700 },
    });
    page.setDefaultTimeout(7_000);
    page.on("pageerror", (error) => errors.push(error.message));
    let runs = 0;
    let delayed:
      | {
          ready: ReturnType<typeof deferred<void>>;
          release: ReturnType<typeof deferred<void>>;
        }
      | undefined;
    await page.exposeFunction(
      "invoke",
      async (operation: string, ...args: unknown[]) => {
        if (operation === "setDialogLanguage") return;
        const result: unknown = dispatchDesktopRequest(
          handlers,
          operation,
          args,
        );
        if (operation === "runPrettier") {
          runs++;
          const hold = delayed;
          if (hold) {
            const formatted = await result;
            hold.ready.resolve();
            await hold.release.promise;
            return formatted;
          }
        }
        return result;
      },
    );
    await page.addInitScript(
      ({ id, path, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        localStorage.setItem("editing", "true");
        localStorage.setItem("selected", JSON.stringify(path));
        const title = locale === "ja" ? "整形の差分" : "Formatting preview";
        const observation = {
          applyInitiallyDisabled: false,
          sawPreview: false,
        };
        Reflect.set(window, "formattingDiffObservation", observation);
        new MutationObserver(() => {
          const preview = document.querySelector(
            `dialog[aria-label="${title}"]`,
          );
          const apply =
            preview?.querySelector<HTMLButtonElement>("button.primary");
          if (apply && !observation.sawPreview) {
            observation.sawPreview = true;
            observation.applyInitiallyDisabled = apply.disabled;
          }
        }).observe(document, { childList: true, subtree: true });
        const invoke: (
          operation: string,
          ...args: unknown[]
        ) => Promise<unknown> = Reflect.get(window, "invoke");
        let formattingReplies = 0;
        Reflect.set(window, "grove", {
          invoke: async (operation: string, ...args: unknown[]) => {
            const result = await invoke(operation, ...args);
            if (operation === "runPrettier")
              Reflect.set(window, "formattingReplies", ++formattingReplies);
            return result;
          },
          on: () => () => {},
        });
      },
      { id: session.id, path, locale: language },
    );
    await page.goto(entrypoint);
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    const lines = page.locator(".gc-file-host .view-line");
    await lines.first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(draft);
    const bookmarks = page.getByRole("region", { name: "ブックマーク" });
    const mark = page.locator(".gc-file-host .gc-line-bookmark");
    if (ja) {
      const add = page.getByRole("button", {
        name: "現在行をブックマーク",
        exact: true,
      });
      await add.press("Enter");
      await bookmarks
        .getByRole("button", { name: `${path}:5`, exact: true })
        .waitFor();
      await lines.getByText("// keep middle", { exact: true }).click();
      await add.press("Enter");
      await bookmarks
        .getByRole("button", { name: `${path}:3`, exact: true })
        .waitFor();
      await lines.first().click();
      await add.press("Enter");
      await bookmarks
        .getByRole("button", { name: `${path}:1`, exact: true })
        .waitFor();
    }
    const action = page.getByRole("button", {
      name: ja ? "Prettier で整形" : "Format with Prettier",
      exact: true,
    });
    const confirmation = page.getByRole("dialog", {
      name: ja ? "Prettier を実行" : "Run Prettier",
    });
    const preview = page.getByRole("dialog", {
      name: ja ? "整形の差分" : "Formatting preview",
    });
    await action.waitFor();
    await installPrettierFixture(session.cwd);
    await action.focus();
    await page.keyboard.press("Enter");
    await confirmation.waitFor();
    await confirmation.getByText(path, { exact: true }).waitFor();
    await confirmation.getByText(session.cwd, { exact: true }).waitFor();
    await confirmation.getByText(/^Prettier 3\./).waitFor();
    await confirmation
      .getByText(join(session.cwd, "node_modules/prettier/index.cjs"), {
        exact: true,
      })
      .waitFor();
    await confirmation
      .getByText(join(session.cwd, config), { exact: true })
      .waitFor();
    assert.equal(runs, 0);
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${language}-confirm.png` });
    await page.keyboard.press("Escape");
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(
      await action.evaluate((button) => document.activeElement === button),
      true,
    );
    async function requestFormatting() {
      await action.click();
      await confirmation
        .getByRole("button", { name: ja ? "Prettier を実行" : "Run Prettier" })
        .click();
    }
    async function holdFormatting() {
      const hold = { ready: deferred<void>(), release: deferred<void>() };
      delayed = hold;
      await requestFormatting();
      await Promise.race([
        hold.ready.promise,
        pause(7_000, undefined, { ref: false }).then(() =>
          assert.fail("整形結果が届きませんでした。"),
        ),
      ]);
      return hold;
    }
    await requestFormatting();
    await preview.waitFor();
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${language}-preview.png` });
    const previewLines = preview.locator(".modified .view-line");
    try {
      await previewLines.filter({ hasText: formattedDraft }).waitFor();
    } catch (error) {
      throw Error(
        JSON.stringify(await preview.locator(".view-line").allInnerTexts()),
        { cause: error },
      );
    }
    assert.deepEqual(
      await page.evaluate(() =>
        Reflect.get(window, "formattingDiffObservation"),
      ),
      { applyInitiallyDisabled: true, sawPreview: true },
    );
    assert.equal(runs, 1);
    assert.equal(await readFile(diskFile, "utf8"), saved);
    const applyButton = preview.getByRole("button", {
      name: ja ? "適用" : "Apply",
    });
    if (screenshot) {
      await applyButton.click({ trial: true });
      await page.screenshot({ path: `${screenshot}-${language}-preview.png` });
    }
    await applyButton.click();
    await preview.waitFor({ state: "hidden" });
    await lines.filter({ hasText: formattedDraft }).waitFor();
    if (ja) assert.equal(await mark.count(), 3);
    assert.equal(await readFile(diskFile, "utf8"), saved);

    await page
      .locator(".gc-file-host :focus")
      .first()
      .waitFor({ state: "attached" });
    await page.keyboard.press("Control+z");
    await lines.filter({ hasText: /const\s+draft=\{/ }).waitFor();
    if (ja) assert.equal(await mark.count(), 3);
    const save = page.getByRole("button", {
      name: ja ? "保存" : "Save",
      exact: true,
    });
    await save.click();
    await page.getByText(ja ? "保存済み" : "Saved", { exact: true }).waitFor();
    assert.equal(await readFile(diskFile, "utf8"), saved + draft);
    if (ja) {
      await requestFormatting();
      await preview.getByRole("button", { name: "適用" }).click();
      await page
        .locator(".gc-file-host :focus")
        .first()
        .waitFor({ state: "attached" });
      await page.keyboard.press("Control+z");
      await page.getByText("保存済み", { exact: true }).waitFor();
      assert.equal(await save.isDisabled(), true);
      assert.equal(await readFile(diskFile, "utf8"), saved + draft);
      for (const fixture of lineBoundaryFixtures) {
        await page.getByTitle(fixture.path, { exact: true }).click();
        await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
        await requestFormatting();
        await applyButton.click();
        await save.click();
        await page.getByText("保存済み", { exact: true }).waitFor();
        assert.equal(
          await readFile(join(session.cwd, fixture.path), "utf8"),
          fixture.after,
        );
      }
      await page.getByTitle(largePath, { exact: true }).click();
      await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
      const start = performance.now();
      await requestFormatting();
      const apply = preview.getByRole("button", { name: "適用" });
      await preview.locator('section > div[aria-busy="false"]').waitFor();
      const incomplete = await apply.isDisabled();
      if (incomplete)
        await preview
          .getByText("差分全体を表示できませんでした。", { exact: true })
          .waitFor();
      const drawn = await preview.locator(".view-line").count();
      assert.ok(drawn > 0 && drawn < 500, `描画行数が ${drawn} です`);
      await preview
        .getByRole("button", { name: "キャンセル", exact: true })
        .click();
      await preview.waitFor({ state: "hidden" });
      assert.equal(
        await readFile(join(session.cwd, largePath), "utf8"),
        longFile,
      );
      process.stdout.write(
        `65,000 空行の差分を ${Math.round(performance.now() - start)} ms で確認（DOM ${drawn} 行、${incomplete ? "計算打ち切りで適用不可" : "差分表示完了"}）\n`,
      );
    } else {
      const edited = await holdFormatting();
      await lines.filter({ hasText: /const\s+draft/ }).click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" // newer");
      await lines.getByText("// newer", { exact: true }).waitFor();
      edited.release.resolve();
      delayed = undefined;
      await page.waitForFunction(
        (expected) => Reflect.get(window, "formattingReplies") === expected,
        runs,
      );
      await preview.waitFor({ state: "hidden" });
      await save.click();
      await page.getByText("Saved", { exact: true }).waitFor();
      assert.equal(
        await readFile(diskFile, "utf8"),
        `${saved}${draft.replace(";\r\n", "; // newer\r\n")}`,
      );

      await requestFormatting();
      await preview.getByRole("button", { name: "Apply" }).click();
      await save.click();
      await page.getByText("Saved", { exact: true }).waitFor();
      assert.equal(
        await readFile(diskFile, "utf8"),
        "\uFEFF// keep before\r\nconst saved = { key: 1 }\r\n// keep middle\r\nconst draft = { value: 2 } // newer\r\n// keep after\r\n",
      );

      await writeFile(
        join(session.cwd, config),
        "export default { semi: true };\n",
      );
      const switched = await holdFormatting();
      await page.getByRole("button", { name: /^別の整形の作業ツリー/ }).click();
      switched.release.resolve();
      await page.waitForFunction(
        (expected) => Reflect.get(window, "formattingReplies") === expected,
        runs,
      );
      await page.getByRole("button", { name: "Files", exact: true }).click();
      await page.getByTitle("src/", { exact: true }).click();
      await page.getByTitle(path, { exact: true }).click();
      await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
      await preview.waitFor({ state: "hidden" });
      await lines.filter({ hasText: /const\s+saved=\{/ }).waitFor();
      assert.equal(await readFile(join(other.cwd, path), "utf8"), saved);
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
