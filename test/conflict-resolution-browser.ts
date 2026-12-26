import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const scratch = await mkdtemp(join(tmpdir(), "grove-resolve-browser-"));
const repository = join(scratch, "repo");
const screenshots = process.env.GROVE_CONFLICT_SCREENSHOTS;
process.env.ADE_WORKTREES = join(scratch, "trees");
const service = new Service(join(scratch, "sessions.sqlite"), () => {});
const browser = await launchChromium();

try {
  await mkdir(repository);
  const standardPath = "theme.txt";
  const ambiguousPaths = [
    "theme notes.txt",
    "theme  notes.txt",
    "theme\tnotes.txt",
  ];
  const allPaths = [standardPath, ...ambiguousPaths];
  const base = "theme = default\n";
  const stage2 = "theme = dark\n";
  const stage3 = "theme = light\n";
  const resolution = "theme = auto\n";
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  async function commitTheme(cwd: string, source: string, paths = allPaths) {
    for (const path of paths) await writeFile(join(cwd, path), source);
    git(cwd, "add", "--", ...paths);
    git(cwd, ...testGitIdentity, "commit", "-qm", "set theme");
  }
  git(repository, "init", "-qb", "main", "--template=");
  git(repository, "config", "rerere.enabled", "false");
  await commitTheme(repository, base);
  const jaSession = await service.api.create(repository, "統合する変更");
  const enSession = await service.api.create(repository, "Second integration");
  git(repository, "switch", "-qc", "incoming");
  await commitTheme(repository, stage3);
  git(repository, "switch", "-q", "main");
  await writeFile(join(repository, "draft.txt"), "personal work\n");
  const originalIndex = await readFile(join(repository, ".git", "index"));

  const pageErrors: string[] = [];
  for (const locale of ["ja", "en"] as const) {
    const ja = locale === "ja";
    const sourcePath = ja ? ambiguousPaths[2] : standardPath;
    const session = ja ? jaSession : enSession;
    const workFile = join(session.cwd, sourcePath);
    const sessionGit = (...args: string[]) => git(session.cwd, ...args);
    await commitTheme(session.cwd, stage2, ja ? ambiguousPaths : [sourcePath]);
    assert.throws(() => sessionGit(...testGitIdentity, "merge", "incoming"), {
      status: 1,
    });
    const conflictEntries = sessionGit("ls-files", "--unmerged");
    const otherConflictEntries = ja
      ? sessionGit(
          "ls-files",
          "--unmerged",
          "-z",
          "--",
          ...ambiguousPaths.slice(0, 2),
        )
      : "";
    const withMarkers = await readFile(workFile, "utf8");

    const page = await browser.newPage({
      viewport: ja ? { width: 1400, height: 800 } : { width: 850, height: 690 },
    });
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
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
    let writes = 0;
    let delayNextConflictList = false;
    const deliverConflictList = deferred<void>();
    await page.exposeFunction(
      "invoke",
      async (operation: string, ...args: unknown[]) => {
        if (operation === "stageConflict") writes++;
        if (operation === "conflictPaths" && delayNextConflictList) {
          delayNextConflictList = false;
          const result = await dispatchDesktopRequest(
            handlers,
            operation,
            args,
          );
          await deliverConflictList.promise;
          return result;
        }
        return dispatchDesktopRequest(handlers, operation, args);
      },
    );
    await page.addInitScript(
      ({ id, locale }) => {
        localStorage.setItem("grove.locale", locale);
        localStorage.setItem("current", JSON.stringify(id));
        window.grove = {
          invoke: Reflect.get(window, "invoke"),
          on: () => () => {},
        };
      },
      { id: session.id, locale },
    );
    await page.goto(new URL("../dist/index.html", import.meta.url).href);
    const opener = page.getByRole("button", {
      name: ja ? "Git の競合" : "Git conflicts",
      exact: true,
    });
    const dialog = page.getByRole("dialog", {
      name: ja ? "Git の競合" : "Git conflicts",
    });
    const comparison = dialog.getByLabel(ja ? "比較する版" : "Compare against");
    const workingVersion = dialog.getByRole("region", {
      name: ja ? "保存済みの作業ファイル" : "Saved working file",
    });
    const gitVersion = dialog.getByRole("region", {
      name: ja ? "Git インデックスの版" : "Git index version",
    });
    const stage = dialog.getByRole("button", {
      name: ja ? "解消内容を確認" : "Review resolution",
    });
    const confirm = dialog.getByRole("button", {
      name: ja ? "ステージして解消" : "Stage resolution",
    });
    const refresh = dialog.getByRole("button", {
      name: ja ? "競合を再取得" : "Refresh conflicts",
    });
    await opener.focus();
    await page.keyboard.press("Enter");
    if (ja) {
      const selector = dialog.getByLabel("競合ファイル");
      await selector.selectOption(sourcePath);
      assert.deepEqual(
        new Set(await selector.locator("option").allTextContents()),
        new Set([
          "theme\\u0020notes.txt",
          "theme\\u0020\\u0020notes.txt",
          "theme\\tnotes.txt",
        ]),
      );
      assert.equal(await selector.inputValue(), sourcePath);
    }
    await workingVersion.getByText("<<<<<<< HEAD", { exact: false }).waitFor();
    await comparison.selectOption("1");
    await gitVersion.getByText(base.trim()).waitFor();
    await comparison.selectOption("2");
    await gitVersion.getByText(stage2.trim()).waitFor();
    await comparison.selectOption("3");
    await gitVersion.getByText(stage3.trim()).waitFor();
    assert.equal(await stage.isEnabled(), false);
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}-markers.png` });

    await dialog
      .getByRole("button", {
        name: ja ? "エディターで開く" : "Open in editor",
      })
      .click();
    await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
    await page.locator(".gc-file-host .view-line").first().click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText(resolution);
    await opener.click();
    await stage.waitFor();
    assert.equal(await stage.isEnabled(), false);
    assert.equal(writes, 0);
    assert.equal(await readFile(workFile, "utf8"), withMarkers);
    await page.keyboard.press("Escape");
    assert.equal(
      await opener.evaluate((button) => button === document.activeElement),
      true,
    );
    await page
      .getByRole("button", {
        name: ja ? "保存" : "Save",
        exact: true,
      })
      .click();
    await page.getByText(ja ? "保存済み" : "Saved", { exact: true }).waitFor();

    await page.locator(".gc-file-host .view-line").first().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("unsaved");
    await page
      .getByText(ja ? "未保存・下書きあり" : "Modified · backed up", {
        exact: true,
      })
      .waitFor();
    await opener.click();
    await workingVersion.getByText(resolution.trim()).waitFor();
    assert.equal(await stage.isEnabled(), false);
    assert.equal(await readFile(workFile, "utf8"), resolution);
    await page.keyboard.press("Escape");
    await page.locator(".gc-file-host .view-line").first().click();
    assert.equal(
      await page
        .locator(".gc-file-host")
        .evaluate((element) => element.contains(document.activeElement)),
      true,
    );
    await page.keyboard.press("Control+z");
    try {
      await page
        .getByText(ja ? "保存済み" : "Saved", { exact: true })
        .waitFor();
    } catch (cause) {
      throw new Error(
        await page.locator(".gc-file-host .view-lines").innerText(),
        { cause },
      );
    }

    if (!ja) await chmod(workFile, 0o755);
    await opener.click();
    await workingVersion.getByText(resolution.trim()).waitFor();
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}.png` });
    const draftAlert = dialog.getByRole("alert");
    const reviewDeadline = Date.now() + 5_000;
    while (!(await confirm.isVisible())) {
      assert.ok(
        Date.now() < reviewDeadline,
        "保存済みの版を確認できませんでした",
      );
      await stage.click();
      await confirm.or(draftAlert).first().waitFor();
    }
    await dialog
      .getByText(
        ja
          ? "ステージするモード · 実行権なし (100644)"
          : "Mode to stage · Executable (100755)",
        { exact: true },
      )
      .waitFor();
    assert.equal(writes, 0);
    if (ja)
      await dialog
        .getByText(
          "theme\\tnotes.txt の表示中の保存済み本文をステージしますか？",
          { exact: false },
        )
        .waitFor();
    await page.keyboard.press("Control+Tab");
    await dialog.getByText(session.cwd, { exact: true }).waitFor();
    assert.equal(sessionGit("ls-files", "--unmerged"), conflictEntries);
    if (screenshots)
      await page.screenshot({ path: `${screenshots}-${locale}-confirm.png` });

    if (ja) {
      const external = "theme = changed elsewhere\n";
      await writeFile(workFile, external);
      await confirm.click();
      await dialog
        .getByRole("alert")
        .filter({
          hasText:
            "競合を再取得して、ステージと作業ファイルを確認してください。",
        })
        .waitFor();
      assert.equal(sessionGit("ls-files", "--unmerged"), conflictEntries);
      assert.equal(await readFile(workFile, "utf8"), external);
      assert.equal(await confirm.count(), 0);

      await writeFile(workFile, resolution);
      await refresh.click();
      await workingVersion.getByText(resolution.trim()).waitFor();
      await stage.click();
    }
    delayNextConflictList = ja;
    await confirm.click();
    if (ja) {
      const remainingFiles = dialog.getByLabel("競合ファイル");
      try {
        await dialog
          .getByText("theme\\tnotes.txt をステージしました。", { exact: true })
          .waitFor();
        await dialog.getByText("読み込み中…", { exact: true }).waitFor();
        assert.equal(await remainingFiles.count(), 0);
      } finally {
        deliverConflictList.resolve();
      }
      await remainingFiles.waitFor();
      assert.deepEqual(
        (await remainingFiles.locator("option").allTextContents()).sort(),
        ["theme\\u0020\\u0020notes.txt", "theme\\u0020notes.txt"],
      );
      assert.ok(otherConflictEntries);
      assert.equal(
        sessionGit(
          "ls-files",
          "--unmerged",
          "-z",
          "--",
          ...ambiguousPaths.slice(0, 2),
        ),
        otherConflictEntries,
      );
    } else {
      await dialog.getByText("No unresolved conflicts.").waitFor();
      assert.equal(sessionGit("ls-files", "--unmerged"), "");
    }
    assert.equal(writes, ja ? 2 : 1);
    assert.equal(sessionGit("ls-files", "--unmerged", "--", sourcePath), "");
    assert.equal(sessionGit("show", `:${sourcePath}`), resolution);
    assert.ok(
      sessionGit("ls-files", "--stage", "--", sourcePath).startsWith(
        ja ? "100644 " : "100755 ",
      ),
    );
    assert.equal(await readFile(workFile, "utf8"), resolution);
    assert.equal(
      await readFile(join(repository, "draft.txt"), "utf8"),
      "personal work\n",
    );
    assert.deepEqual(
      await readFile(join(repository, ".git", "index")),
      originalIndex,
    );
    await page.close();
  }
  assert.deepEqual(pageErrors, []);
  logger.info(
    "日本語と英語で Git の競合を比較し、保存と確認を経て対象ファイルだけをステージできました。",
  );
} finally {
  await browser.close();
  await service.shutdown();
  service.store.db.close();
  await rm(scratch, { recursive: true, force: true });
}
