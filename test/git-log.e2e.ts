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
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { browserSignal } from "./browserSignal.ts";
import { deferred } from "./deferred.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const operationTimeoutMs = 9_000;

test(
  "コミット比較とファイルの変更履歴から過去の差分を開き、下書きと作業先を保つ",
  { timeout: 60_000 },
  async () => {
    const scratch = mkdtempSync(
      join(tmpdir(), "grove-commit-history-browser-"),
    );
    const repository = join(scratch, "repo");
    const screenshots = process.env.GROVE_GIT_LOG_SCREENSHOTS;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      mkdirSync(repository);
      const path = "料金 [JP].txt";
      const git = (cwd: string, ...args: string[]) =>
        execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
      function commit(subject: string, file: string, content: string) {
        writeFileSync(join(repository, file), content + "\n");
        git(repository, "add", "--", file);
        git(repository, ...testGitIdentity, "commit", "-qm", subject);
        return git(repository, "rev-parse", "HEAD");
      }
      function checkoutState(cwd: string) {
        const index = git(
          cwd,
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "index",
        );
        return {
          head: git(cwd, "rev-parse", "HEAD"),
          index: readFileSync(index),
          contents: readFileSync(join(cwd, path), "utf8"),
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
      commit("Original rate file", path, "Original rate");
      git(repository, "rm", "-q", "--", path);
      mkdirSync(join(repository, path));
      const archivedPath = `${path}/archived.txt`;
      commit("Archive rates in a directory", archivedPath, "Archived base");
      commit("Update archived rate", archivedPath, "Archived update");
      git(repository, "rm", "-q", "--", archivedPath);
      rmSync(join(repository, path), { recursive: true, force: true });
      const root = commit("Base rates", path, "Old rate");
      const release = commit("Reduce shipping rate", path, "Reduced rate");
      git(repository, "branch", "incoming");
      git(repository, "switch", "-qc", "topic");
      commit("Topic rate", path, "Topic rate");
      commit("Record topic note", "topic-note.txt", "Saved topic note");
      git(repository, "switch", "-q", "main");
      commit("Main rate", path, "Main rate");
      git(
        repository,
        ...testGitIdentity,
        "merge",
        "-q",
        "--no-ff",
        "-Xours",
        "-m",
        "Merge billing note",
        "topic",
      );
      const head = commit("Update unrelated notes", "notes.txt", "New notes");
      const session = await service.api.create(repository, "料金の見直し");
      const other = await service.api.create(repository, "別の作業");
      writeFileSync(join(session.cwd, path), "Change for review\n");
      writeFileSync(join(repository, path), "Staged upstream work\n");
      git(repository, "add", "--", path);
      writeFileSync(join(repository, path), "Unstaged upstream work\n");
      const originalState = checkoutState(repository);
      const sessionState = checkoutState(session.cwd);
      const otherState = checkoutState(other.cwd);

      const browser = await launchChromium();
      try {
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
        const errors: string[] = [];
        for (const locale of ["ja", "en"] as const) {
          const japanese = locale === "ja";
          const label = (ja: string, en: string) => (japanese ? ja : en);
          const page = await browser.newPage({
            viewport: japanese
              ? { width: 1280, height: 800 }
              : { width: 560, height: 720 },
          });
          page.setDefaultTimeout(operationTimeoutMs);
          page.on("pageerror", (error) => errors.push(error.message));
          const replyHeld = browserSignal("Git 履歴の応答", operationTimeoutMs);
          const releaseReply = deferred<void>();
          const cancelled = browserSignal(
            "Git 履歴の取得の取消要求",
            operationTimeoutMs,
          );
          let pendingRequest: unknown;
          let holdReply = false;
          await page.exposeFunction(
            "invoke",
            async (method: string, ...args: unknown[]) => {
              const dispatch = async () =>
                dispatchDesktopRequest(handlers, method, args);
              const hold = method === "gitCommitHistory" && holdReply;
              if (
                method === "gitCommitHistoryCancel" &&
                args[0] === session.id &&
                args[1] === pendingRequest
              ) {
                const result = await dispatch().catch(cancelled.fail);
                cancelled.resolve();
                return result;
              }
              if (hold) holdReply = false;
              const result = await (hold
                ? dispatch().catch(replyHeld.fail)
                : dispatch());
              if (hold) {
                pendingRequest = args[3];
                replyHeld.resolve();
                await releaseReply.promise;
              }
              return result;
            },
          );
          await page.addInitScript(
            ({ id, locale, path }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("selected", JSON.stringify(path));
              if (locale === "en") localStorage.setItem("editing", "true");
              window.grove = { invoke: window.invoke, on: () => () => {} };
            },
            { id: session.id, locale, path },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const openerName = label("Git のコミットを比較", "File history");
          const opener = page.getByRole("button", {
            name: openerName,
            exact: true,
          });
          const draft = page.locator("#gc-comment");
          if (japanese) {
            await page
              .locator(".modified .view-line")
              .getByText("Change for review")
              .click();
            await page.keyboard.press("Alt+c");
            await draft.fill("レビューの下書き");
          } else {
            await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
          }
          await opener.click();
          const parent = page.getByRole("dialog", {
            name: openerName,
            exact: true,
          });
          if (japanese) {
            await parent
              .getByRole("combobox", { name: "比較先", exact: true })
              .selectOption("refs/heads/incoming");
          }
          const historyName = label("コミット履歴", "Commit history");
          const entry = parent.getByRole("button", {
            name: historyName,
            exact: true,
          });
          await entry.click();
          const history = page.getByRole("dialog", {
            name: historyName,
            exact: true,
          });
          await history
            .getByText(japanese ? release : head, { exact: true })
            .waitFor();
          assert.equal(
            await history
              .getByRole("button", { name: /Update unrelated notes/ })
              .count(),
            0,
          );
          if (japanese)
            git(repository, "update-ref", "refs/heads/incoming", head);
          else {
            await history.getByText(path, { exact: true }).waitFor();
            await history
              .getByRole("button", { name: /Update archived rate/ })
              .click();
            await history
              .getByRole("combobox", { name: "Changed file" })
              .getByRole("option", { name: `Modified · ${archivedPath}` })
              .waitFor({ state: "attached" });
            await history
              .locator(".original .view-line")
              .getByText("Archived base")
              .waitFor();
            await history
              .locator(".modified .view-line")
              .getByText("Archived update")
              .waitFor();
            await history
              .getByRole("button", { name: "Back to history" })
              .click();
            await history
              .getByText(/changes beneath it when it was a folder/)
              .waitFor();
            await history
              .getByRole("button", { name: /Merge billing note/ })
              .click();
            await history
              .getByText(
                /No displayable changes against the first parent match this filter/,
              )
              .waitFor();
            if (screenshots)
              await page.screenshot({
                path: join(screenshots, "git-log-merge-en.png"),
              });
            await history
              .getByRole("textbox", { name: "File or folder" })
              .clear();
            await history
              .locator(".modified .view-line")
              .getByText("Saved topic note")
              .waitFor();
            await history
              .getByRole("button", { name: "Back to history" })
              .click();
          }

          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `git-log-${locale}.png`),
            });
          const search = history.getByRole("textbox", {
            name: label("表示中のコミットを検索", "Search displayed commits"),
          });
          await search.fill(release.slice(0, 10));
          assert.equal(
            await history.getByRole("button", { name: /Base rates/ }).count(),
            0,
          );
          const chosen = history.getByRole("button", {
            name: /Reduce shipping rate/,
          });
          await chosen.press("Enter");
          await history.getByText(root, { exact: true }).waitFor();
          await history.getByText(release, { exact: true }).waitFor();
          await history
            .locator(".original .view-line")
            .getByText("Old rate")
            .waitFor();
          await history
            .locator(".modified .view-line")
            .getByText("Reduced rate")
            .waitFor();
          assert.equal(
            await history
              .locator("section.dialog")
              .evaluate((panel) => panel.scrollWidth <= panel.clientWidth),
            true,
          );
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `git-log-diff-${locale}.png`),
            });
          await history
            .getByRole("button", {
              name: label("履歴に戻る", "Back to history"),
            })
            .click();
          assert.equal(
            await chosen.evaluate(
              (button) => button === document.activeElement,
            ),
            true,
          );
          assert.equal(await search.inputValue(), release.slice(0, 10));

          try {
            holdReply = true;
            await history
              .getByRole("button", {
                name: label("履歴を読み込む", "Load history"),
              })
              .click();
            await replyHeld.wait();
            await page.keyboard.press("Escape");
            await history.waitFor({ state: "hidden" });
            await cancelled.wait();
          } finally {
            releaseReply.resolve();
          }
          assert.equal(
            await entry.evaluate((button) => button === document.activeElement),
            true,
          );
          if (japanese) {
            git(repository, "update-ref", "-d", "refs/heads/incoming");
            await entry.click();
            await history
              .getByRole("alert")
              .getByText(/履歴を取得できませんでした/)
              .waitFor();
            const historyBase = history.getByRole("combobox", {
              name: "履歴の起点",
            });
            assert.equal(await historyBase.inputValue(), "refs/heads/incoming");
            await historyBase.selectOption("HEAD");
            await history
              .getByRole("button", { name: "履歴を読み込む" })
              .click();
            await history.getByText(head, { exact: true }).waitFor();
            await page.keyboard.press("Escape");
            await history.waitFor({ state: "hidden" });
          }
          await page.keyboard.press("Escape");
          await parent.waitFor({ state: "hidden" });
          if (japanese)
            assert.equal(await draft.inputValue(), "レビューの下書き");
          await page.close();
        }
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
      assert.deepEqual(checkoutState(repository), originalState);
      assert.deepEqual(checkoutState(session.cwd), sessionState);
      assert.deepEqual(checkoutState(other.cwd), otherState);
    } finally {
      await service.shutdown();
      service.store.db.close();
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);
