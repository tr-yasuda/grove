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
      execFileSync("git", ["update-ref", "--stdin"], {
        cwd: repository,
        input: Array.from(
          { length: 24 },
          (_, i) => `create refs/heads/versions/v${100 + i} ${release}\n`,
        ).join(""),
      });
      git(repository, "update-ref", "refs/remotes/origin/shipping", release);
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
              name: label("含むブランチを調べる", "Find containing branches"),
            })
            .press("Enter");
          await history.getByText("main", { exact: true }).waitFor();
          assert.equal(
            await history.getByText("incoming", { exact: true }).count(),
            japanese ? 1 : 0,
          );
          await history.getByText("origin/shipping", { exact: true }).waitFor();
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `containing-branches-${locale}.png`),
            });
          await history
            .getByRole("button", {
              name: label(
                "次のページ（ローカルブランチ）",
                "Next page (Local branches)",
              ),
            })
            .press("Enter");
          await history.getByText("versions/v123", { exact: true }).waitFor();
          const branchFilter = history.getByRole("searchbox", {
            name: label("ブランチ名で絞り込む", "Filter by branch name"),
          });
          await branchFilter.fill("versions/v100");
          await history.getByText("versions/v100", { exact: true }).waitFor();
          await history
            .getByRole("button", {
              name: label("ブランチを再検索", "Search branches again"),
            })
            .click();
          await history.getByText("main", { exact: true }).waitFor();
          assert.equal(await branchFilter.inputValue(), "");
          await history
            .getByRole("button", {
              name: label("ブランチの結果を閉じる", "Close branch results"),
            })
            .click();
          await history
            .locator(".modified .view-line")
            .getByText("Reduced rate")
            .waitFor();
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

test(
  "ローカル履歴全体を絞り込み、次の結果を追加して古い版の差分を確認する",
  { timeout: 60_000 },
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), "grove-commit-search-browser-"));
    const repository = join(scratch, "repo");
    const screenshots = process.env.GROVE_GIT_LOG_SCREENSHOTS;
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      mkdirSync(repository);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repository, encoding: "utf8" }).trim();
      const path = "rates.txt";
      git("init", "-qb", "main", "--template=", "--object-format=sha256");
      const historyCount = 155;
      const fixture = Array.from({ length: historyCount }, (_, index) => {
        const email =
          index === 0
            ? "former+rates@example.org"
            : "current+rates@example.org";
        const date = 1_700_000_000 + index;
        // ニューヨークで夏時間に切り替わる日の最終秒と翌日の午前0時。
        const authored =
          index === 0
            ? 1_710_129_599
            : index === historyCount - 1
              ? 1_710_129_600
              : date;
        const subject =
          index === 0 ? "Original rate sheet" : `Rate review ${index}`;
        const body = `rates ${index}\n`;
        return [
          "commit refs/heads/main",
          `author Aoi <${email}> ${authored} +0000`,
          `committer Fixture <fixture@example.org> ${date} +0000`,
          `data ${Buffer.byteLength(subject)}`,
          subject,
          `M 100644 inline ${path}`,
          `data ${Buffer.byteLength(body)}`,
          body,
        ].join("\n");
      }).join("\n");
      execFileSync("git", ["fast-import", "--quiet"], {
        cwd: repository,
        input: fixture,
      });
      git("restore", "--source=HEAD", "--staged", "--worktree", "--", path);
      const tip = git("rev-parse", "HEAD");
      const root = git("rev-list", "--max-parents=0", "HEAD");
      const session = await service.api.create(repository, "料金の履歴を調査");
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
        for (const locale of ["ja", "en"] as const) {
          const japanese = locale === "ja";
          const label = (ja: string, en: string) => (japanese ? ja : en);
          const page = await browser.newPage({
            timezoneId: "America/New_York",
            viewport: { width: japanese ? 560 : 390, height: 720 },
          });
          page.setDefaultTimeout(operationTimeoutMs);
          const releaseFirstSearch = deferred<void>();
          let holdFirstSearch = true;
          await page.exposeFunction(
            "invoke",
            async (method: string, ...args: unknown[]) => {
              const hold =
                method === "gitCommitHistorySearch" && holdFirstSearch;
              if (hold) holdFirstSearch = false;
              const result = await dispatchDesktopRequest(
                handlers,
                method,
                args,
              );
              if (hold) await releaseFirstSearch.promise;
              return result;
            },
          );
          await page.addInitScript(
            ({ id, path, locale }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("grove.locale", locale);
              localStorage.setItem("selected", JSON.stringify(path));
              if (locale === "en") localStorage.setItem("editing", "true");
              window.grove = { invoke: window.invoke, on: () => () => {} };
            },
            { id: session.id, path, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const opener = label("Git のコミットを比較", "File history");
          if (!japanese)
            await page.locator('.gc-file-host[aria-busy="false"]').waitFor();
          await page.getByRole("button", { name: opener, exact: true }).click();
          const historyName = label("コミット履歴", "Commit history");
          await page
            .getByRole("dialog", { name: opener, exact: true })
            .getByRole("button", { name: historyName, exact: true })
            .click();
          const history = page.getByRole("dialog", {
            name: historyName,
            exact: true,
          });
          const start = history.getByRole("combobox", {
            name: label("履歴の起点", "History starting point"),
          });
          await start
            .locator('option[value="refs/heads/main"]')
            .waitFor({ state: "attached" });
          await start.selectOption("refs/heads/main");
          await history
            .getByRole("button", {
              name: label("履歴を読み込む", "Load history"),
            })
            .click();
          await history.getByText(tip, { exact: true }).waitFor();
          git("update-ref", "refs/heads/main", root, tip);

          const initialQuery = history.getByRole("textbox", {
            name: label("表示中のコミットを検索", "Search displayed commits"),
          });
          const author = history.getByRole("textbox", {
            name: label(
              "著者名またはメールで絞り込む",
              "Filter by author name or email",
            ),
          });
          const chosen = history.getByRole("button", {
            name: /Original rate sheet/,
          });
          const list = history.getByRole("list");
          assert.equal(await list.getByRole("listitem").count(), 150);
          const from = history.getByLabel(label("開始日", "From"), {
            exact: true,
          });
          const through = history.getByLabel(label("終了日", "Through"), {
            exact: true,
          });
          const searchFull = history.getByRole("button", {
            name: label("履歴全体を検索", "Search full history"),
          });
          await from.press("1");
          await history.getByRole("alert").waitFor();
          assert.equal(await searchFull.getAttribute("aria-disabled"), "true");
          await from.fill("2024-03-10");
          assert.equal(await list.getByRole("listitem").count(), 1);
          await from.press("Backspace");
          assert.ok(
            await from.evaluate(
              (field: HTMLInputElement) => field.validity.badInput,
            ),
          );
          assert.equal(await list.getByRole("listitem").count(), 0);
          assert.equal(await searchFull.getAttribute("aria-disabled"), "true");
          await history.getByRole("alert").waitFor();
          await from.fill("2024-03-10");
          assert.equal(await list.getByRole("listitem").count(), 1);
          await through.fill("2024-03-10");
          await history
            .getByText(
              label(
                "検索条件に一致するコミットはありません。",
                "No displayed commits match the search.",
              ),
            )
            .waitFor();
          await initialQuery.fill("Original rate  Aoi");
          await author.fill("FORMER+rates@");
          assert.equal(await chosen.count(), 0);
          try {
            await author.press("Enter");
            const stop = history.getByRole("button", {
              name: label("検索を中止", "Stop search"),
            });
            await stop.waitFor();
            if (japanese) {
              await page.keyboard.press("Tab");
              assert.ok(
                await history
                  .getByRole("button", { name: "コードの変更を検索" })
                  .evaluate((field) => field === document.activeElement),
              );
            }
            await page.keyboard.press("Tab");
            assert.ok(
              await searchFull.evaluate(
                (button) => button === document.activeElement,
              ),
            );
            await page.keyboard.press("Tab");
            assert.equal(
              await stop.evaluate(
                (button) => button === document.activeElement,
              ),
              true,
            );
          } finally {
            releaseFirstSearch.resolve();
          }
          await chosen.waitFor();
          assert.equal(
            await searchFull.evaluate(
              (button) => button === document.activeElement,
            ),
            true,
          );
          assert.match(await chosen.innerText(), /former\+rates@example\.org/);
          assert.equal(await list.getByRole("listitem").count(), 1);
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `git-log-full-${locale}.png`),
            });

          await chosen.press("Enter");
          await history.getByText(root, { exact: true }).waitFor();
          await history
            .locator(".modified .view-line")
            .getByText("rates 0")
            .waitFor();
          await history
            .getByRole("button", {
              name: label("履歴に戻る", "Back to history"),
            })
            .click();
          assert.equal(
            await chosen.evaluate((entry) => entry === document.activeElement),
            true,
          );
          assert.equal(await author.inputValue(), "FORMER+rates@");

          const query = history.getByRole("textbox", {
            name: label("コミットを検索", "Search commits"),
          });
          assert.equal(await through.inputValue(), "2024-03-10");
          await from.clear();
          await through.clear();
          await query.fill("rate Aoi");
          await author.clear();
          await history
            .getByRole("button", {
              name: label("履歴全体を検索", "Search full history"),
            })
            .click();
          const more = history.getByRole("button", {
            name: label("次の150件を表示", "Show the next 150 commits"),
          });
          await more.waitFor();
          assert.equal(await list.getByRole("listitem").count(), 150);
          assert.equal(await chosen.count(), 0);
          await more.press("Enter");
          await chosen.waitFor({ state: "attached" });
          assert.equal(await list.getByRole("listitem").count(), historyCount);
          assert.equal(await more.count(), 0);
          assert.equal(
            await history
              .locator("section.dialog")
              .evaluate(
                (panel) =>
                  panel.scrollWidth <= panel.clientWidth &&
                  panel.scrollHeight <= panel.clientHeight,
              ),
            true,
          );
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `git-log-more-${locale}.png`),
            });
          await chosen.click();
          await history
            .locator(".modified .view-line")
            .getByText("rates 0")
            .waitFor();
          await history
            .getByRole("button", {
              name: label("履歴に戻る", "Back to history"),
            })
            .click();
          const longQuery = Array.from({ length: 500 }, () => "rate").join(" ");
          await query.fill(longQuery);
          await author.fill("AOI");
          await history
            .getByRole("button", {
              name: label("履歴全体を検索", "Search full history"),
            })
            .click();
          await history
            .getByText(longQuery, { exact: true })
            .waitFor({ state: "attached" });
          assert.equal(
            await list.evaluate((node) => node.clientHeight > 0),
            true,
          );
          assert.equal(await list.evaluate((node) => node.scrollTop), 0);
          assert.equal(await query.inputValue(), longQuery);
          assert.equal(await author.inputValue(), "AOI");
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `git-log-long-${locale}.png`),
            });
          if (japanese) {
            await page.setViewportSize({ width: 1020, height: 660 });
            assert.equal(
              await list.evaluate((node) => node.clientHeight > 0),
              true,
            );
            if (screenshots)
              await page.screenshot({
                path: join(screenshots, "git-log-long-wide-ja.png"),
              });
          }
          await list.getByRole("button", { name: /Rate review 154/ }).click();
          await history
            .locator(".modified .view-line")
            .getByText("rates 154")
            .waitFor();
          git("update-ref", "refs/heads/main", tip, root);
          await page.close();
        }
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

test("削除したコードを調べ、呼び方の変更と出現数の変化を区別して該当ファイルを開く", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "grove-code-history-"));
  const repository = join(scratch, "repo");
  const screenshots = process.env.GROVE_GIT_LOG_SCREENSHOTS;
  process.env.ADE_WORKTREES = join(scratch, "trees");
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  try {
    mkdirSync(repository);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repository });
    git("init", "-qb", "main", "--template=");
    function record(subject: string, code: string) {
      writeFileSync(join(repository, "rates.txt"), code + "\n");
      writeFileSync(join(repository, "notes.txt"), subject + "\n");
      git("add", ".");
      git(...testGitIdentity, "commit", "-qm", subject);
    }
    record("Add delivery rates", "rate(10)");
    record("Raise delivery rates", "rate(20)");
    record("Switch pricing", "price(20)");
    const session = await service.api.create(repository, "料金の変更を確認");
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
      for (const locale of ["ja", "en"] as const) {
        const japanese = locale === "ja";
        const label = (ja: string, en: string) => (japanese ? ja : en);
        const page = await browser.newPage({
          viewport: { width: japanese ? 1280 : 390, height: 800 },
        });
        page.setDefaultTimeout(operationTimeoutMs);
        await page.exposeFunction(
          "invoke",
          (method: string, ...args: unknown[]) =>
            dispatchDesktopRequest(handlers, method, args),
        );
        await page.addInitScript(
          ({ id, locale }) => {
            localStorage.setItem("current", JSON.stringify(id));
            localStorage.setItem("grove.locale", locale);
            window.grove = { invoke: window.invoke, on: () => () => {} };
          },
          { id: session.id, locale },
        );
        await page.goto(new URL("../dist/index.html", import.meta.url).href);
        const opener = label("Git のコミットを比較", "Compare Git commits");
        await page.getByRole("button", { name: opener, exact: true }).click();
        const title = label("コミット履歴", "Commit history");
        await page
          .getByRole("dialog", { name: opener, exact: true })
          .getByRole("button", { name: title, exact: true })
          .click();
        const history = page.getByRole("dialog", { name: title, exact: true });
        const code = history.getByRole("textbox", {
          name: label("コードの文字列", "Code text"),
        });
        const toggle = history.getByRole("button", {
          name: label("コードの変更を検索", "Search code changes"),
        });
        await toggle.click();
        await code.fill("rate(");
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `code-form-${locale}.png`),
          });
        const submit = history.getByRole("button", {
          name: label("履歴全体を検索", "Search full history"),
        });
        await submit.click();
        await history
          .getByText(
            label(
              "検索結果 3 件を表示しています。",
              "Showing 3 matching commits.",
            ),
            { exact: true },
          )
          .waitFor();
        const modified = history.getByRole("button", {
          name: /Raise delivery rates/,
        });
        await modified.waitFor();
        await toggle.click();
        await history
          .getByRole("combobox", { name: label("一致条件", "Match condition") })
          .selectOption("count");
        await submit.click();
        await history
          .getByText(
            label(
              "検索結果 2 件を表示しています。",
              "Showing 2 matching commits.",
            ),
            { exact: true },
          )
          .waitFor();
        assert.equal(await modified.count(), 0);
        const removed = history.getByRole("button", { name: /Switch pricing/ });
        await removed.waitFor();
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `code-results-${locale}.png`),
          });
        await toggle.click();
        await code.fill("Switch pricing");
        await toggle.click();
        await removed.click();
        const matching = history.getByRole("checkbox", {
          name: label(
            "コード検索に一致したファイルのみ",
            "Only files matching the code search",
          ),
        });
        await matching.waitFor();
        assert.equal(await matching.isChecked(), true);
        await history
          .locator(".original .view-line")
          .getByText("rate(20)")
          .waitFor();
        await history
          .locator(".modified .view-line")
          .getByText("price(20)")
          .waitFor();
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `code-changes-${locale}.png`),
          });
        await matching.uncheck();
        await history
          .getByRole("option", { name: /notes.txt/ })
          .waitFor({ state: "attached" });
        await history
          .getByRole("button", { name: label("履歴に戻る", "Back to history") })
          .click();
        await toggle.click();
        assert.equal(await code.inputValue(), "Switch pricing");
        assert.equal(await modified.count(), 0);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    await service.shutdown();
    service.store.db.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
