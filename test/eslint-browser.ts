import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { join } from "node:path";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import {
  installEslintFixture,
  lintConfig,
  lintDraft,
  lintPath,
  savedLintSource,
} from "./fixtures/editorEslint.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-eslint-browser-"));
process.env.ADE_WORKTREES = join(scratch, "trees");
const repository = join(scratch, "repo");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();
try {
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(join(repository, lintPath), savedLintSource);
  await writeFile(join(repository, "eslint.config.mjs"), lintConfig);
  await writeFile(join(repository, ".gitignore"), "/node_modules/\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.api.create(repository, "編集中のファイル");
  const executable = await installEslintFixture(session.cwd);
  const second = await service.api.create(repository, "別の作業ツリー");
  await installEslintFixture(second.cwd);
  const entrypoint = new URL("../dist/index.html", import.meta.url).href;
  const screenshot = process.env.GROVE_ESLINT_SCREENSHOTS;
  const errors: string[] = [];

  for (const language of ["ja", "en"] as const) {
    const ja = language === "ja";
    const page = await browser.newPage({
      viewport: ja
        ? { width: 1400, height: 800 }
        : { width: 1020, height: 660 },
    });
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (error) => errors.push(error.message));
    let runs = 0;
    let holdResult = false;
    const ready = deferred<void>();
    const release = deferred<void>();
    const returned = deferred<void>();
    await page.exposeFunction(
      "invoke",
      async (operation: string, ...args: unknown[]) => {
        if (operation === "setDialogLanguage") return;
        assert(Object.hasOwn(service.api, operation), operation);
        const handler: unknown = Reflect.get(service.api, operation);
        assert(typeof handler === "function", operation);
        if (operation !== "runEslint")
          return Reflect.apply(handler, service.api, args);
        runs++;
        const result: unknown = await Reflect.apply(handler, service.api, args);
        if (holdResult) {
          ready.resolve();
          await release.promise;
          returned.resolve();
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
        Reflect.set(window, "grove", {
          invoke: Reflect.get(window, "invoke"),
          on: () => () => {},
        });
      },
      { id: session.id, path: lintPath, locale: language },
    );
    await page.goto(entrypoint);
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    const startLabel = ja ? "ESLint で検査" : "Check with ESLint";
    const confirmLabel = ja ? "ESLint を実行" : "Run ESLint";
    const action = page.getByRole("button", { name: startLabel, exact: true });
    const confirm = page.getByRole("dialog", { name: confirmLabel });
    const problems = page.getByRole("region", {
      name: ja ? "問題" : "Problems",
    });
    await page.locator(".gc-file-host .view-line").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(lintDraft.slice(savedLintSource.length));
    await action.focus();
    await page.keyboard.press("Enter");
    await confirm.waitFor();
    await confirm.getByText(lintPath, { exact: true }).waitFor();
    await confirm.getByText(session.cwd, { exact: true }).waitFor();
    await confirm.getByText(executable, { exact: true }).waitFor();
    await confirm
      .getByText(join(session.cwd, "eslint.config.mjs"), { exact: true })
      .waitFor();
    assert.equal(runs, 0);
    assert.equal(
      await confirm
        .getByRole("button", {
          name: ja ? "キャンセル" : "Cancel",
          exact: true,
        })
        .evaluate((button) => document.activeElement === button),
      true,
    );
    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${language}-confirm.png` });
    await page.keyboard.press("Escape");
    await confirm.waitFor({ state: "hidden" });
    assert.equal(
      await action.evaluate((button) => document.activeElement === button),
      true,
    );
    await action.click();
    await confirm
      .getByRole("button", { name: confirmLabel, exact: true })
      .click();
    await problems.getByText("no-unused-vars", { exact: true }).waitFor();
    await problems.getByText("no-console", { exact: true }).waitFor();
    assert.equal(runs, 1);
    assert.equal(
      await readFile(join(session.cwd, lintPath), "utf8"),
      savedLintSource,
    );
    await problems.getByText("2:7", { exact: true }).waitFor();
    await problems.getByText("2:19", { exact: true }).waitFor();
    const toolbar = await page.locator(".grove-code .gc-bar").boundingBox();
    const save = await page
      .getByRole("button", { name: ja ? "保存" : "Save", exact: true })
      .boundingBox();
    assert.ok(
      toolbar && save && save.x + save.width <= toolbar.x + toolbar.width,
    );

    if (screenshot)
      await page.screenshot({ path: `${screenshot}-${language}-problems.png` });
    if (!ja) {
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.getByText("Saved", { exact: true }).waitFor();
      await problems.getByText("no-unused-vars", { exact: true }).waitFor();
      assert.equal(
        await readFile(join(session.cwd, lintPath), "utf8"),
        lintDraft,
      );
    }
    const issue = problems.getByRole("button", { name: /no-unused-vars/ });
    await issue.focus();
    await page.keyboard.press("Enter");
    await page
      .locator(".gc-file-host :focus")
      .first()
      .waitFor({ state: "attached" });
    await page.keyboard.insertText("changed_");
    await page
      .locator(".gc-file-host .view-line")
      .getByText("changed_draftOnly", { exact: true })
      .waitFor();
    await problems
      .getByText("no-unused-vars", { exact: true })
      .waitFor({ state: "hidden" });
    holdResult = true;
    await action.click();
    await confirm
      .getByRole("button", { name: confirmLabel, exact: true })
      .click();
    await problems
      .getByText(ja ? "検査中…" : "Checking…", { exact: true })
      .waitFor();
    await Promise.race([
      ready.promise,
      pause(8_000, undefined, { ref: false }).then(() =>
        assert.fail("ESLint の結果が届きませんでした。"),
      ),
    ]);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: /^別の作業ツリー/ }).click();
    await problems.waitFor({ state: "hidden" });
    release.resolve();
    await returned.promise;
    holdResult = false;
    await page
      .getByRole("button", { name: ja ? "ファイル" : "Files", exact: true })
      .click();
    await page.getByTitle("src/", { exact: true }).click();
    await page.getByTitle(lintPath, { exact: true }).click();
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    assert.equal(
      await problems.getByText("no-unused-vars", { exact: true }).count(),
      0,
    );
    await action.click();
    await confirm.getByText(second.cwd, { exact: true }).waitFor();
    await confirm
      .getByRole("button", { name: confirmLabel, exact: true })
      .click();
    await problems
      .getByText(ja ? "指摘はありません。" : "No ESLint issues.", {
        exact: true,
      })
      .waitFor();
    assert.equal(runs, 3);
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
