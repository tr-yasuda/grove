import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-staged-browser-"));
const repository = join(scratch, "repo");
const screenshots = process.env.GROVE_STAGED_SCREENSHOTS;
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();

const rules = "rules.txt";
const secondary = "tax rates.txt";
const conflicted = "conflict.txt";
const renamedFrom = "old\tname.txt";
const renamedTo = "new\nname.txt";
const removed = "removed.txt";
const binary = "opaque.dat";
const initialContent = {
  [rules]: "base billing rule\n",
  [secondary]: "base tax rule\n",
  [conflicted]: "merge base\n",
  [renamedFrom]: "historical name\n",
  [removed]: "obsolete rule\n",
  [binary]: "\0\x01\x02",
};
const stagedRules = "staged billing rule";
const stagedTax = "staged tax rule";
const newTax = "new staged tax rule";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
}

async function checkoutState(cwd: string, paths = Object.keys(initialContent)) {
  const index = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  );
  return {
    head: git(cwd, "rev-parse", "HEAD"),
    index: await readFile(index),
    files: await Promise.all(paths.map((path) => readFile(join(cwd, path)))),
  };
}

async function stageAndRestore(cwd: string, path: string, content: string) {
  const target = join(cwd, path);
  const original = await readFile(target);
  await writeFile(target, content + "\n");
  git(cwd, "add", "--", path);
  await writeFile(target, original);
}

try {
  await mkdir(repository);
  git(
    repository,
    "init",
    "-qb",
    "main",
    "--template=",
    "--object-format=sha256",
  );
  for (const [path, content] of Object.entries(initialContent)) {
    await writeFile(join(repository, path), content);
  }
  git(repository, "add", "--all");
  git(repository, ...testGitIdentity, "commit", "-qm", "Base rules");
  const sibling = await service.api.create(repository, "別件のセッション");
  await stageAndRestore(repository, rules, "main staged rule");
  await writeFile(join(repository, rules), "main work in progress\n");
  await stageAndRestore(sibling.cwd, rules, "sibling staged rule");
  await writeFile(join(sibling.cwd, rules), "sibling work in progress\n");
  const originalCheckout = await checkoutState(repository);
  const siblingCheckout = await checkoutState(sibling.cwd);

  const errors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const japanese = locale === "ja";
    const language = <T>(ja: T, en: T) => (japanese ? ja : en);
    const session = await service.api.create(repository, "料金の見直し");
    const headRule = language(
      initialContent[rules].trimEnd(),
      "billing rule in current HEAD",
    );
    await writeFile(join(session.cwd, rules), headRule + "\n");
    git(session.cwd, "add", "--", rules);
    git(
      session.cwd,
      ...testGitIdentity,
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Advance review HEAD",
    );
    await stageAndRestore(session.cwd, rules, stagedRules);
    await stageAndRestore(session.cwd, secondary, stagedTax);
    git(session.cwd, "update-index", "--split-index");

    const page = await browser.newPage({
      viewport: japanese
        ? { width: 1320, height: 820 }
        : { width: 780, height: 720 },
    });
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (error) => errors.push(error.message));
    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
      choose: async () => undefined,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    let listRequest = "";
    await page.exposeFunction(
      "invoke",
      (method: string, ...args: unknown[]) => {
        if (method === "gitStagedChanges" && typeof args[1] === "string")
          listRequest = args[1];
        return dispatchDesktopRequest(handlers, method, args);
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        window.grove = {
          invoke: (...args) => window.invoke(...args),
          on: () => () => {},
        };
      },
      { id: session.id, locale },
    );

    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page
      .locator(".work output")
      .filter({
        hasText: language(
          /^ステージ済みの内容が作業ツリーと異なります。/,
          /^Staged changes differ from the worktree/,
        ),
      })
      .waitFor();
    assert.equal(git(session.cwd, "diff", "HEAD", "--", rules, secondary), "");
    const currentCheckout = await checkoutState(session.cwd);
    const from = page.getByRole("combobox", {
      name: language("比較元", "From"),
      exact: true,
    });
    const to = page.getByRole("combobox", {
      name: language("比較先", "To"),
      exact: true,
    });
    const checkpoint = service.api
      .detail(session.id)
      .points.find(({ label }) => label === "Snapshot");
    assert(checkpoint);
    if (!japanese) await from.selectOption(checkpoint.rev);
    await to.selectOption(checkpoint.rev);
    await page
      .getByText(
        language(
          "選択した2つの版に差分はありません",
          "No differences between the selected versions",
        ),
        { exact: true },
      )
      .waitFor();
    const comparison = [await from.inputValue(), await to.inputValue()];
    assert.equal(comparison[1], checkpoint.rev);
    const draft = page.locator("#prompt");
    await draft.fill("料金レビューの下書き");
    const title = language("ステージ済みの差分", "Staged changes");
    const opener = page.getByRole("button", { name: title, exact: true });
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const preview = dialog.getByRole("region", {
      name: language("ファイルの差分", "File diff"),
    });
    const files = dialog.getByRole("combobox", {
      name: language("ファイル", "File"),
      exact: true,
    });
    const refresh = dialog.getByRole("button", {
      name: language("一覧を更新", "Refresh list"),
      exact: true,
    });
    const modifiedText = (line: string) =>
      preview.locator(".modified .view-lines").getByText(line, { exact: true });

    await opener.press("Enter");
    await dialog.getByText(currentCheckout.head, { exact: true }).waitFor();
    await preview
      .locator(".line-delete")
      .getByText(headRule, { exact: true })
      .waitFor();
    await modifiedText(stagedRules).waitFor();
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `staged-review-${locale}.png`),
      });
    assert.deepEqual(await checkoutState(session.cwd), currentCheckout);
    assert.equal(
      await service.api.gitStagedFile(sibling.id, listRequest, rules),
      null,
    );
    await assert.rejects(
      service.api.gitStagedFile(session.id, listRequest, removed),
    );

    await stageAndRestore(session.cwd, secondary, newTax);
    const restagedCheckout = await checkoutState(session.cwd);
    await files.selectOption(secondary);
    await modifiedText(stagedTax).waitFor();
    assert.equal(await modifiedText(newTax).count(), 0);
    const previousRequest = listRequest;
    await refresh.press("Enter");
    await modifiedText(newTax).waitFor();
    assert.equal(
      await service.api.gitStagedFile(session.id, previousRequest, secondary),
      null,
    );
    assert.deepEqual(await checkoutState(session.cwd), restagedCheckout);

    git(session.cwd, "mv", "--", renamedFrom, renamedTo);
    git(session.cwd, "rm", "--cached", "-q", "--", removed);
    git(session.cwd, "update-index", "--chmod=+x", "--", rules);
    const conflictOid = git(session.cwd, "rev-parse", "HEAD:" + conflicted);
    const absent = "0".repeat(conflictOid.length);
    execFileSync("git", ["update-index", "--index-info"], {
      cwd: session.cwd,
      input: `0 ${absent}\t${conflicted}\n100644 ${conflictOid} 1\t${conflicted}\n100644 ${conflictOid} 2\t${conflicted}\n`,
    });
    git(session.cwd, "update-index", "--chmod=+x", "--", binary);
    const paths = Object.keys(initialContent)
      .filter((path) => path !== renamedFrom)
      .concat(renamedTo);
    const conflictingCheckout = await checkoutState(session.cwd, paths);
    await refresh.press("Enter");
    await dialog
      .getByText(language(/^未解決の競合/, /^There are unresolved conflicts/))
      .waitFor();
    assert.equal(
      await files.getByRole("option", { name: /conflict\.txt/ }).count(),
      0,
    );
    await files
      .getByRole("option", { name: language(/^改名 · /, /^Renamed · /) })
      .waitFor({ state: "attached" });
    await files.selectOption(renamedTo);
    await modifiedText(initialContent[renamedFrom].trim()).waitFor();
    await files.selectOption(removed);
    await preview
      .locator(".line-delete")
      .getByText(initialContent[removed].trim(), { exact: true })
      .waitFor();
    await files.selectOption(binary);
    await dialog
      .getByText(language("モード 100644 → 100755", "Mode 100644 → 100755"), {
        exact: true,
      })
      .waitFor();
    await dialog
      .getByRole("alert")
      .filter({
        hasText: language(/^本文を表示できません/, /^Could not show the file/),
      })
      .waitFor();
    assert.equal(await preview.count(), 0);
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `staged-mode-${locale}.png`),
      });
    assert.deepEqual(
      await checkoutState(session.cwd, paths),
      conflictingCheckout,
    );

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await opener.evaluate((button) => document.activeElement === button),
      true,
    );
    assert.equal(await draft.inputValue(), "料金レビューの下書き");
    assert.deepEqual(
      [await from.inputValue(), await to.inputValue()],
      comparison,
    );
    assert.deepEqual(await checkoutState(repository), originalCheckout);
    assert.deepEqual(await checkoutState(sibling.cwd), siblingCheckout);

    git(
      session.cwd,
      "switch",
      "--discard-changes",
      "--orphan",
      "first-" + locale,
    );
    await opener.press("Enter");
    await dialog
      .getByText(
        language("ステージ済みの変更はありません。", "No staged changes."),
      )
      .waitFor();
    await writeFile(join(session.cwd, "new-empty.txt"), "");
    await writeFile(join(session.cwd, "intent-only.txt"), "");
    git(session.cwd, "add", "--", "new-empty.txt");
    git(session.cwd, "add", "-N", "--", "intent-only.txt");
    await refresh.press("Enter");
    await dialog
      .getByText(
        language(
          /初回コミット前の空の版/,
          /Empty base before the first commit/,
        ),
      )
      .waitFor();
    await files
      .getByRole("option", {
        name: language("追加 · new-empty.txt", "Added · new-empty.txt"),
      })
      .waitFor({ state: "attached" });
    assert.equal(await files.getByRole("option").count(), 1);

    const partialSource = "before-rename.txt";
    const partialTarget = "after-rename.txt";
    const commonLines = "tax calculations stay here\n".repeat(12);
    await writeFile(
      join(session.cwd, partialSource),
      locale + " old heading\n" + commonLines,
    );
    git(session.cwd, "add", "--", partialSource);
    git(session.cwd, ...testGitIdentity, "commit", "-qm", "Base before rename");
    git(session.cwd, "mv", "--", partialSource, partialTarget);
    await writeFile(
      join(session.cwd, partialTarget),
      locale + " new heading\n" + commonLines,
    );
    git(session.cwd, "add", "--", partialTarget);
    const missingOid = git(session.cwd, "rev-parse", "HEAD:" + partialSource);
    const missingBlob = git(
      session.cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects/" + missingOid.slice(0, 2) + "/" + missingOid.slice(2),
    );
    await rm(missingBlob);
    await refresh.press("Enter");
    await dialog
      .getByText(
        language(/^改名を判定できないため/, /^Rename detection is unavailable/),
      )
      .waitFor();
    assert.deepEqual(await files.getByRole("option").allTextContents(), [
      language("追加 · ", "Added · ") + partialTarget,
      language("削除 · ", "Deleted · ") + partialSource,
    ]);
    await modifiedText(locale + " new heading").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.close();
  }
  assert.deepEqual(errors, []);
  logger.info(
    "実 Git と日英のブラウザー画面で、ステージ済み差分と作業ツリーの保全を確認しました。",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
