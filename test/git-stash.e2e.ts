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
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = mkdtempSync(join(tmpdir(), "grove-stash-browser-"));
const repository = join(scratch, "repo");
const screenshots = process.env.GROVE_STASH_SCREENSHOTS;
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();

try {
  mkdirSync(repository);
  const file = "rules.txt";
  const formatFile = "format.txt";
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  function checkoutState(cwd: string) {
    const index = git(
      cwd,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ).trim();
    return {
      head: git(cwd, "rev-parse", "HEAD"),
      status: git(cwd, "--no-optional-locks", "status", "--porcelain=v1"),
      index: readFileSync(index),
      contents: readFileSync(join(cwd, file), "utf8"),
    };
  }

  git(
    repository,
    "init",
    "-qb",
    "main",
    "--template=",
    "--object-format=sha256",
  );
  writeFileSync(join(repository, file), "base billing rule\n");
  writeFileSync(join(repository, formatFile), "same file text\n");
  git(repository, "add", "--", file, formatFile);
  git(repository, ...testGitIdentity, "commit", "-qm", "Base rules");

  const branch = "feature/ledger-reconciliation";
  git(repository, "branch", branch);
  const writer = await service.api.create(repository, "作成する側");
  const reader = await service.api.create(repository, "確認する側");
  writeFileSync(join(reader.cwd, file), "review session billing rule\n");
  writeFileSync(join(repository, file), "main checkout work in progress\n");
  git(repository, "add", "--", file);
  writeFileSync(join(repository, file), "main checkout more work\n");

  const errors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const japanese = locale === "ja";
    const language = <T>(ja: T, en: T) => (japanese ? ja : en);
    const runtime = locale;
    const stashMessage = `saved billing notes ${runtime}`;
    const untrackedFile = "notes [draft].txt";
    writeFileSync(join(writer.cwd, file), "staged billing rule\n");
    git(writer.cwd, "add", "--", file);
    writeFileSync(join(writer.cwd, file), "unstaged billing rule\n");
    writeFileSync(join(writer.cwd, untrackedFile), "memo saved as untracked\n");
    git(writer.cwd, ...testGitIdentity, "stash", "push", "-qum", stashMessage);
    const oid = git(writer.cwd, "rev-parse", "refs/stash").trim();

    const page = await browser.newPage({
      viewport: japanese
        ? { width: 1360, height: 840 }
        : { width: 780, height: 720 },
    });
    page.setDefaultTimeout(7_000);
    page.on("pageerror", (error) => errors.push(error.message));
    const oldRequestStarted = deferred<void>();
    const releaseOldRequest = deferred<void>();
    let delayStagedPreview = false;
    const handlers = {
      ...service.api,
      flushDraftStorage: () => {},
      reloadRenderer: async () => {},
      setDialogLanguage: () => {},
      pluginCatalog: async () => "",
      choose: async () => repository,
      terminal: async () => {},
      input: () => {},
      terminalDrained: () => {},
    };
    await page.exposeFunction(
      "invoke",
      async (method: string, ...args: unknown[]) => {
        const result: unknown = await dispatchDesktopRequest(
          handlers,
          method,
          args,
        );
        if (
          method === "gitStashFile" &&
          args[2] === "staged" &&
          delayStagedPreview
        ) {
          delayStagedPreview = false;
          oldRequestStarted.resolve();
          await releaseOldRequest.promise;
        }
        return result;
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        window.grove = {
          invoke: async (method, ...args) => {
            const invoke: Window["grove"]["invoke"] = Reflect.get(
              window,
              "invoke",
            );
            const result = await invoke(method, ...args);
            if (method === "gitStashFile" && args[2] === "staged") {
              const data = document.documentElement.dataset;
              data.stashStagedReplies = String(
                Number(data.stashStagedReplies ?? 0) + 1,
              );
            }
            return result;
          },
          on: () => () => {},
        };
      },
      { id: reader.id, locale },
    );

    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    await page
      .locator(".work .modified .view-lines")
      .getByText("review session billing rule", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: /^作成する側/ }).click();
    await page
      .locator('button[aria-current="true"]')
      .filter({ hasText: "作成する側" })
      .waitFor();
    await page.getByRole("button", { name: /^確認する側/ }).click();
    await page
      .locator(".work .modified .view-lines")
      .getByText("review session billing rule", { exact: true })
      .waitFor();
    const viewport = page.viewportSize();
    assert(viewport);
    await page.setViewportSize({ width: 780, height: viewport.height });
    const toolbar = page.locator(".revisions");
    async function checkRevisionControls() {
      const controls = await toolbar.evaluate((bar) => {
        const bounds = bar.getBoundingClientRect();
        function selectedWidth(select: HTMLSelectElement) {
          const probe = document.createElement("select");
          probe.add(new Option(select.selectedOptions[0]?.text));
          probe.style.cssText =
            "position:fixed;visibility:hidden;max-width:none;width:max-content";
          select.after(probe);
          const width = probe.getBoundingClientRect().width;
          probe.remove();
          return width;
        }
        return Array.from(bar.querySelectorAll("button, select"), (element) => {
          const rect = element.getBoundingClientRect();
          return {
            visible:
              rect.width > 0 &&
              rect.left >= bounds.left &&
              rect.right <= Math.min(bounds.right, window.innerWidth) &&
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom,
            fits:
              element instanceof HTMLSelectElement
                ? selectedWidth(element) <= rect.width
                : element.scrollWidth <= element.clientWidth,
            select: element.tagName === "SELECT",
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
          };
        });
      });
      for (const [index, control] of controls.entries()) {
        assert(control.visible && control.fits, JSON.stringify(control));
        for (const other of controls.slice(index + 1))
          assert(control.right <= other.left || control.bottom <= other.top);
      }
      const revisions = controls.filter((control) => control.select);
      assert.equal(revisions.length, 2);
      return revisions;
    }
    const narrow = await checkRevisionControls();
    assert.equal(narrow[0]?.left, narrow[1]?.left);
    const heading = page
      .locator(".work .tabs")
      .getByText(language("レビュー", "Review"), { exact: true });
    assert(
      await heading.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const bounds = element.closest(".tabs")?.getBoundingClientRect();
        const lines = range.getClientRects();
        return (
          bounds &&
          lines.length === 1 &&
          lines[0].top >= bounds.top &&
          lines[0].bottom <= bounds.bottom
        );
      }),
    );
    const currentFile = page
      .locator(".work .tabs")
      .getByText(file, { exact: true });
    assert(
      await currentFile.evaluate(
        (element) =>
          element.clientWidth > 0 && element.scrollWidth <= element.clientWidth,
      ),
    );
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `toolbar-${runtime}.png`),
      });
    await page.setViewportSize(viewport);
    const from = page.getByRole("combobox", {
      name: language("比較元", "From"),
      exact: true,
    });
    const to = page.getByRole("combobox", {
      name: language("比較先", "To"),
      exact: true,
    });
    const reviewSnapshot = service.api
      .detail(reader.id)
      .points.find(({ label }) => label === "Snapshot");
    assert(reviewSnapshot);
    await to.selectOption(reviewSnapshot.rev);
    await page.setViewportSize({ width: 1250, height: viewport.height });
    await checkRevisionControls();
    await page.setViewportSize(viewport);
    const reviewFrom = await from.inputValue();
    const reviewTo = await to.inputValue();
    assert.equal(reviewTo, reviewSnapshot.rev);
    const draft = page.locator("#prompt");
    await draft.fill("stash を確認してから依頼を書く");

    const opener = page.getByRole("button", { name: "Git stash", exact: true });
    const dialog = page.getByRole("dialog", { name: "Git stash", exact: true });
    const select = dialog.getByRole("combobox", { name: "stash", exact: true });
    const preview = dialog.getByRole("region", {
      name: language("stash の差分", "Stash diff"),
    });
    const staged = dialog.getByRole("button", {
      name: language(/^ステージ済み /, /^Staged /),
    });
    const unstaged = dialog.getByRole("button", {
      name: language(/^未ステージ /, /^Unstaged /),
    });
    const untracked = dialog.getByRole("button", {
      name: language(/^未追跡 /, /^Untracked /),
    });
    const refresh = dialog.getByRole("button", {
      name: language("一覧を更新", "Refresh list"),
    });
    const stagedText = preview
      .locator(".modified .view-lines")
      .getByText("staged billing rule", { exact: true });
    const unstagedText = preview
      .locator(".modified .view-lines")
      .getByText("unstaged billing rule", { exact: true });
    const notes = preview
      .locator(".modified .view-lines")
      .getByText("memo saved as untracked", { exact: true });
    const originalCheckout = checkoutState(repository);
    const currentCheckout = checkoutState(reader.cwd);
    const originalStashList = git(writer.cwd, "stash", "list", "--format=%H");

    await opener.press("Enter");
    await select
      .getByRole("option", { name: new RegExp(stashMessage) })
      .waitFor({ state: "attached" });
    await select.selectOption("stash@{0}");
    await dialog.getByText(oid, { exact: true }).waitFor();
    await stagedText.waitFor();
    const previewWidths = await preview.evaluate((region) => ({
      available: region.clientWidth,
      rendered: region.querySelector(".grove-code")?.clientWidth ?? 0,
    }));
    assert(previewWidths.available > 0);
    assert.equal(previewWidths.rendered, previewWidths.available);
    await preview
      .locator(".line-delete")
      .getByText("base billing rule", { exact: true })
      .click();
    assert.equal(await dialog.getByRole("alert").count(), 0);
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `git-stash-${runtime}.png`),
      });

    await unstaged.press("Enter");
    await unstagedText.waitFor();
    await preview
      .locator(".line-delete")
      .getByText("staged billing rule", { exact: true })
      .waitFor();
    await untracked.press("Enter");
    await notes.waitFor();
    assert.equal(await unstagedText.count(), 0);
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `git-stash-untracked-${runtime}.png`),
      });

    assert.deepEqual(checkoutState(repository), originalCheckout);
    assert.deepEqual(checkoutState(reader.cwd), currentCheckout);
    assert.equal(
      git(writer.cwd, "stash", "list", "--format=%H"),
      originalStashList,
    );

    delayStagedPreview = true;
    await staged.press("Enter");
    await Promise.race([
      oldRequestStarted.promise,
      new Promise<never>((_, reject) => {
        setTimeout(
          () =>
            reject(
              new Error("遅延する stash の差分要求を確認できませんでした。"),
            ),
          7_000,
        ).unref();
      }),
    ]);
    await untracked.press("Enter");
    await notes.waitFor();
    releaseOldRequest.resolve();
    await page.waitForFunction(
      () => document.documentElement.dataset.stashStagedReplies === "2",
    );
    await notes.waitFor();
    assert.equal(await stagedText.count(), 0);

    writeFileSync(join(writer.cwd, file), "newer billing experiment\n");
    git(
      writer.cwd,
      ...testGitIdentity,
      "stash",
      "push",
      "-qm",
      `newer experiment ${runtime}`,
    );
    await refresh.press("Enter");
    await select
      .getByRole("option", { name: new RegExp(`newer experiment ${runtime}`) })
      .waitFor({ state: "attached" });
    await dialog.getByText(oid, { exact: true }).waitFor();
    assert.equal(await select.inputValue(), "stash@{1}");
    await notes.waitFor();

    git(writer.cwd, "stash", "drop", "-q", "stash@{1}");
    await refresh.press("Enter");
    const missing = dialog.getByRole("alert").filter({
      hasText: language(
        "選んだ stash は一覧から削除されました。一覧を更新して選び直してください。",
        "The selected stash was removed. Refresh the list and choose a stash.",
      ),
    });
    await missing.waitFor();
    assert.equal(await select.inputValue(), "");
    assert.equal(await preview.count(), 0);
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `git-stash-removed-${runtime}.png`),
      });

    git(
      writer.cwd,
      ...testGitIdentity,
      "stash",
      "store",
      "-m",
      `restored billing notes ${runtime}`,
      oid,
    );
    await refresh.press("Enter");
    await dialog.getByText(oid, { exact: true }).waitFor();
    assert.equal(await select.inputValue(), "stash@{0}");
    await untracked.press("Enter");
    await notes.waitFor();

    await select.selectOption("stash@{1}");
    await preview
      .locator(".modified .view-lines")
      .getByText("newer billing experiment", { exact: true })
      .waitFor();
    writeFileSync(join(writer.cwd, formatFile), "\uFEFFsame file text\n");
    git(writer.cwd, "add", "--", formatFile);
    git(
      writer.cwd,
      ...testGitIdentity,
      "stash",
      "push",
      "-qm",
      `format only ${runtime}`,
    );
    await refresh.press("Enter");
    await select
      .getByRole("option", { name: new RegExp(`format only ${runtime}`) })
      .waitFor({ state: "attached" });
    await select.selectOption("stash@{0}");
    const format = dialog.getByRole("status", {
      name: language("本文の形式", "Text format"),
    });
    await format
      .getByText(language("変更前 LF · BOM なし", "Before LF · no BOM"), {
        exact: true,
      })
      .waitFor();
    await format
      .getByText(language("変更後 LF · BOM あり", "After LF · BOM"), {
        exact: true,
      })
      .waitFor();
    await format
      .getByText(
        language(
          "件数は本文の変更箇所を示します。",
          "The count shows changed sections of text.",
        ),
        { exact: true },
      )
      .waitFor();
    await preview
      .getByText(language("変更 0 か所", "Changes: 0"), { exact: true })
      .waitFor();
    if (screenshots)
      await page.screenshot({
        path: join(screenshots, `git-stash-format-${runtime}.png`),
      });

    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await opener.evaluate((button) => document.activeElement === button),
      true,
    );
    assert.equal(await draft.inputValue(), "stash を確認してから依頼を書く");
    assert.equal(await from.inputValue(), reviewFrom);
    assert.equal(await to.inputValue(), reviewTo);
    assert.deepEqual(checkoutState(repository), originalCheckout);
    assert.deepEqual(checkoutState(reader.cwd), currentCheckout);
    if (!japanese) {
      await page.setViewportSize({ width: 1380, height: viewport.height });
      const search = { name: "Search everywhere", exact: true };
      await page.getByRole("button", search).click();
      await page.getByRole("combobox", search).fill(branch);
      await page.getByRole("option").filter({ hasText: branch }).click();
      await page
        .getByRole("button", { name: "Compare with working tree" })
        .click();
      await from
        .locator("option:checked")
        .filter({ hasText: branch })
        .waitFor({ state: "attached" });
      await checkRevisionControls();
      await page.setViewportSize({ width: 1280, height: viewport.height });
      await checkRevisionControls();
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  logger.info(
    "Git stash の閲覧、Git の保全、他作業ツリーでの一覧変更、日英の画面を確認しました。",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  rmSync(scratch, { recursive: true, force: true });
}
