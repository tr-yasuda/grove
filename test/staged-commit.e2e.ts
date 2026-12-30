import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { launchChromium } from "./chromium.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const gitVersion = execFileSync("git", ["--version"], { encoding: "utf8" });
const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(gitVersion) ?? [];
const supportsCommits =
  Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 54);
const screenshots = process.env.GROVE_STAGED_COMMIT_SCREENSHOTS;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trimEnd();
}

async function prepareIndex(
  cwd: string,
  path: string,
  staged: string,
  worktree: string,
) {
  await writeFile(join(cwd, path), staged + "\n");
  git(cwd, "add", "--", path);
  await writeFile(join(cwd, path), worktree + "\n");
}

async function checkoutState(cwd: string) {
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
    rules: await readFile(join(cwd, "rates.txt"), "utf8"),
  };
}

test(
  "全ステージを専用ブランチにコミットし、外での変更や応答消失後は履歴と現在の差分を調べる",
  {
    timeout: 65_000,
  },
  async () => {
    if (process.env.CI) assert.ok(supportsCommits, gitVersion.trim());
    const scratch = await mkdtemp(
      join(tmpdir(), "grove-staged-commit-browser-"),
    );
    const repository = join(scratch, "repo");
    const hooks = join(scratch, "hooks");
    process.env.ADE_WORKTREES = join(scratch, "trees");
    const service = new Service(join(scratch, "sessions.sqlite"), () => {});
    try {
      await mkdir(repository);
      await mkdir(hooks);
      git(
        repository,
        "init",
        "-qb",
        "main",
        "--template=",
        "--object-format=sha256",
      );
      git(repository, "config", "user.name", "Grove Browser Test");
      git(repository, "config", "user.email", "browser@example.org");
      git(repository, "config", "commit.gpgSign", "false");
      await writeFile(join(repository, "rates.txt"), "base rate\n");
      git(repository, "add", "--", "rates.txt");
      git(repository, ...testGitIdentity, "commit", "-qm", "Base rates");
      git(repository, "config", "core.hooksPath", hooks);
      await writeFile(
        join(hooks, "pre-commit"),
        "#!/bin/sh\nprintf 'pre-commit ran\n' > hook-output.txt\n",
        { mode: 0o755 },
      );
      await writeFile(
        join(hooks, "post-commit"),
        "#!/bin/sh\nprintf 'post-commit ran\n' > generated-after-commit.txt\ngit add -- generated-after-commit.txt\n",
        { mode: 0o755 },
      );
      const sibling = await service.api.create(repository, "別の作業");
      await prepareIndex(
        repository,
        "rates.txt",
        "main staged rate",
        "main worktree rate",
      );
      await prepareIndex(
        sibling.cwd,
        "rates.txt",
        "sibling staged rate",
        "sibling worktree rate",
      );
      const mainState = await checkoutState(repository);
      const siblingState = await checkoutState(sibling.cwd);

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
        for (const { locale, renamed } of [
          { locale: "ja", renamed: false },
          { locale: "en", renamed: false },
          { locale: "en", renamed: true },
        ] as const) {
          const japanese = locale === "ja";
          const screenshotName = renamed ? "en-renamed" : locale;
          if (renamed) {
            await writeFile(
              join(hooks, "post-commit"),
              "#!/bin/sh\nprintf 'post-commit ran\n' > generated-after-commit.txt\ngit add -- generated-after-commit.txt\ngit branch -m moved-by-hook\n",
            );
          }
          const label = (ja: string, en: string) => (japanese ? ja : en);
          const session = await service.api.create(repository, "料金を見直す");
          const branch = git(session.cwd, "symbolic-ref", "HEAD");
          const original = git(session.cwd, "rev-parse", "HEAD");
          await prepareIndex(
            session.cwd,
            "rates.txt",
            "approved staged rate",
            "unstaged worktree rate",
          );
          await writeFile(
            join(session.cwd, "external.txt"),
            "externally staged rule\n",
          );
          git(session.cwd, "add", "--", "external.txt");
          git(session.cwd, "update-index", "--split-index");

          const page = await browser.newPage({
            viewport: japanese
              ? { width: 1260, height: 800 }
              : { width: 510, height: 690 },
          });
          page.setDefaultTimeout(10_000);
          page.on("pageerror", (error) => errors.push(error.message));
          let commits = 0;
          let loseCommitReply = false;
          await page.exposeFunction(
            "invoke",
            async (method: string, ...args: unknown[]) => {
              if (method === "gitStagedCommit") commits++;
              const result = await dispatchDesktopRequest(
                handlers,
                method,
                args,
              );
              if (method === "gitStagedCommit" && loseCommitReply)
                throw Error("commit response dropped");
              return result;
            },
          );
          await page.addInitScript(
            ({ id, locale }) => {
              localStorage.setItem("current", JSON.stringify(id));
              localStorage.setItem("grove.locale", locale);
              window.grove = {
                invoke: window.invoke,
                on: () => () => {},
              };
            },
            { id: session.id, locale },
          );
          await page.goto(new URL("../dist/index.html", import.meta.url).href);
          const stagedState = await checkoutState(session.cwd);

          const stagedTitle = label("ステージ済みの差分", "Staged changes");
          const commitTitle = label("コミットを準備", "Prepare commit");
          const reviewTitle = label("コミット内容を確認", "Review commit");
          const opener = page.getByRole("button", {
            name: stagedTitle,
            exact: true,
          });
          const staged = page.getByRole("dialog", {
            name: stagedTitle,
            exact: true,
          });
          const prepare = staged.getByRole("button", {
            name: commitTitle,
            exact: true,
          });
          const dialog = page.getByRole("dialog", {
            name: commitTitle,
            exact: true,
          });
          const subject = dialog.getByRole("textbox", {
            name: label("件名", "Subject"),
            exact: true,
          });
          const body = dialog.getByRole("textbox", {
            name: label("本文（任意）", "Body (optional)"),
            exact: true,
          });
          const review = dialog.getByRole("button", {
            name: reviewTitle,
            exact: true,
          });
          const save = dialog.getByRole("button", {
            name: label("ローカルにコミット", "Commit locally"),
            exact: true,
          });
          const history = page.getByRole("dialog", {
            name: label("コミット履歴", "Commit history"),
            exact: true,
          });
          const showHistory = dialog.getByRole("button", {
            name: label("コミット履歴を開く", "Open commit history"),
            exact: true,
          });
          const subjectText = label(
            "料金のルールを更新",
            "Revise billing rules",
          );
          const bodyText = label(
            "税率と料金表を見直します。\n次回の計算から反映します。",
            "Update the rate and tax tables.\nApply to the next calculation.",
          );

          const stagedMismatch = page.getByText(
            /ステージ済みの内容が作業ツリーと異なります/,
          );
          if (japanese) await stagedMismatch.waitFor();

          await opener.press("Enter");
          await staged
            .getByRole("combobox", {
              name: label("ファイル", "File"),
              exact: true,
            })
            .selectOption("rates.txt");
          await staged
            .getByText("approved staged rate", { exact: true })
            .waitFor();
          await prepare.press("Enter");
          assert.equal(
            await subject.evaluate((field) => document.activeElement === field),
            true,
          );
          await subject.fill(subjectText);
          await body.fill(bodyText);
          const imeAllowed = await subject.evaluate((field) => {
            field.dispatchEvent(
              new CompositionEvent("compositionstart", { bubbles: true }),
            );
            const accepted = field.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Enter",
                bubbles: true,
                cancelable: true,
                isComposing: true,
              }),
            );
            field.dispatchEvent(
              new CompositionEvent("compositionend", { bubbles: true }),
            );
            return accepted;
          });
          assert.equal(imeAllowed, false);
          assert.equal(await save.count(), 0);
          if (screenshots)
            await page.screenshot({
              path: join(
                screenshots,
                `staged-commit-message-${screenshotName}.png`,
              ),
            });

          await review.press("Enter");
          if (!supportsCommits) {
            await dialog
              .getByRole("alert")
              .filter({ hasText: "Git 2.54" })
              .waitFor();
            assert.equal(await save.count(), 0);
            assert.equal(commits, 0);
            assert.deepEqual(await checkoutState(session.cwd), stagedState);
            assert.deepEqual(await checkoutState(repository), mainState);
            assert.deepEqual(await checkoutState(sibling.cwd), siblingState);
            await page.close();
            continue;
          }
          await dialog.getByText(branch, { exact: true }).waitFor();
          assert.deepEqual(
            await dialog.getByRole("listitem").allTextContents(),
            [
              label("追加 · external.txt", "Added · external.txt"),
              label("変更 · rates.txt", "Modified · rates.txt"),
            ],
          );
          const confirmHeading = dialog.getByRole("heading", {
            name: reviewTitle,
            exact: true,
          });
          assert.equal(
            await confirmHeading.evaluate(
              (heading) => document.activeElement === heading,
            ),
            true,
          );
          assert.equal(
            await dialog.locator("pre").textContent(),
            subjectText + "\n\n" + bodyText + "\n",
          );
          assert.equal(
            await dialog
              .locator("section.dialog")
              .evaluate(
                (section) => section.scrollWidth === section.clientWidth,
              ),
            true,
          );
          assert.equal(git(session.cwd, "rev-parse", "HEAD"), original);
          assert.equal(commits, 0);
          if (screenshots)
            await page.screenshot({
              path: join(
                screenshots,
                `staged-commit-confirm-${screenshotName}.png`,
              ),
            });

          await prepareIndex(
            session.cwd,
            "rates.txt",
            "restaged rate",
            "unstaged worktree rate",
          );
          await save.press("Enter");
          await dialog
            .getByRole("alert")
            .filter({ hasText: label("確認後に", "changed after review") })
            .waitFor();
          assert.equal(git(session.cwd, "rev-parse", "HEAD"), original);
          assert.equal(await save.count(), 0);
          if (screenshots)
            await page.screenshot({
              path: join(
                screenshots,
                `staged-commit-stale-${screenshotName}.png`,
              ),
            });

          await dialog
            .getByRole("button", {
              name: label(
                "一覧を更新して戻る",
                "Refresh staged changes and go back",
              ),
              exact: true,
            })
            .press("Enter");
          await staged.getByText("restaged rate", { exact: true }).waitFor();
          await prepare.press("Enter");
          assert.equal(await subject.inputValue(), subjectText);
          assert.equal(await body.inputValue(), bodyText);
          await review.press("Enter");
          await save.waitFor();
          loseCommitReply = !japanese && !renamed;
          await save.press("Enter");

          if (japanese) {
            const result = dialog
              .getByRole("status")
              .filter({ hasText: "ローカルにコミットしました。" })
              .or(dialog.getByRole("alert"))
              .first();
            await result.waitFor();
            assert.match(
              (await result.textContent()) ?? "",
              /ローカルにコミットしました。/,
            );
          } else {
            await dialog
              .getByRole("alert")
              .filter({ hasText: "Could not confirm the commit result." })
              .waitFor();
            await page.reload();
            await opener.press("Enter");
            await staged
              .getByRole("button", { name: "Check commit result", exact: true })
              .press("Enter");
            assert.equal(await save.count(), 0);
          }

          const commit = git(session.cwd, "rev-parse", "HEAD");
          const recovery = await service.api.gitStagedCommitRecovery(
            session.id,
          );
          assert.deepEqual(
            recovery?.result,
            renamed
              ? { status: "unknown", reason: "unconfirmed" }
              : { status: "committed", commit },
          );
          if (renamed) {
            assert.throws(() =>
              git(session.cwd, "show-ref", "--verify", "--quiet", "--", branch),
            );
            await dialog
              .getByRole("alert")
              .filter({ hasText: "Could not confirm the commit result." })
              .waitFor();
          } else if (!japanese) {
            await dialog
              .getByText("The recovery record confirms the local commit.", {
                exact: false,
              })
              .waitFor();
          }
          assert.notEqual(commit, original);
          assert.equal(
            git(session.cwd, "symbolic-ref", "HEAD"),
            renamed ? "refs/heads/moved-by-hook" : branch,
          );
          assert.equal(git(session.cwd, "rev-parse", "HEAD^"), original);
          assert.equal(
            git(session.cwd, "show", "HEAD:rates.txt"),
            "restaged rate",
          );
          assert.equal(
            git(session.cwd, "show", "HEAD:external.txt"),
            "externally staged rule",
          );
          assert.equal(
            git(session.cwd, "log", "-1", "--format=%B"),
            subjectText + "\n\n" + bodyText,
          );
          assert.equal(git(session.cwd, "diff", "--cached", "--name-only"), "");
          assert.equal(
            await readFile(join(session.cwd, "rates.txt"), "utf8"),
            "unstaged worktree rate\n",
          );
          assert.equal(
            await readFile(join(session.cwd, "hook-output.txt"), "utf8"),
            "pre-commit ran\n",
          );
          assert.equal(
            await readFile(
              join(session.cwd, "generated-after-commit.txt"),
              "utf8",
            ),
            "post-commit ran\n",
          );
          assert.match(
            git(session.cwd, "status", "--porcelain"),
            /\?\? generated-after-commit\.txt/,
          );
          assert.deepEqual(await checkoutState(repository), mainState);
          assert.deepEqual(await checkoutState(sibling.cwd), siblingState);
          assert.equal(commits, 2);
          if (screenshots)
            await page.screenshot({
              path: join(
                screenshots,
                `staged-commit-result-${screenshotName}.png`,
              ),
            });

          if (!japanese) {
            const lock = git(
              session.cwd,
              "rev-parse",
              "--path-format=absolute",
              "--git-path",
              "index.lock",
            );
            await writeFile(lock, "held by the previous Git operation", {
              flag: "wx",
            });
            try {
              await showHistory.press("Enter");
              await history.getByText(commit, { exact: true }).waitFor();
              await page.keyboard.press("Escape");
              await history.waitFor({ state: "hidden" });
              await dialog
                .getByText(/Could not verify that Git has finished/)
                .waitFor();
              assert.notEqual(
                await service.api.gitStagedCommitRecovery(session.id),
                null,
              );
              assert.equal(
                await dialog
                  .getByRole("button", {
                    name: "Refresh staged changes after checking history",
                    exact: true,
                  })
                  .count(),
                0,
              );
            } finally {
              await rm(lock);
            }
          }

          await showHistory.press("Enter");
          await history.getByText(commit, { exact: true }).waitFor();
          await history.getByText(subjectText, { exact: true }).waitFor();
          if (renamed) {
            await history.getByText(/The original branch is missing/).waitFor();
            assert.equal(
              await history
                .getByRole("combobox", { name: "History starting point" })
                .inputValue(),
              "HEAD",
            );
          }
          if (screenshots)
            await page.screenshot({
              path: join(
                screenshots,
                `staged-commit-history-${screenshotName}.png`,
              ),
            });
          await page.keyboard.press("Escape");
          await history.waitFor({ state: "hidden" });
          assert.equal(
            await showHistory.evaluate(
              (button) => document.activeElement === button,
            ),
            true,
          );
          if (!japanese) {
            await dialog
              .getByRole("button", {
                name: "Refresh staged changes after checking history",
                exact: true,
              })
              .press("Enter");
          } else {
            await page.keyboard.press("Escape");
          }
          await dialog.waitFor({ state: "hidden" });
          assert.equal(
            await service.api.gitStagedCommitRecovery(session.id),
            null,
          );
          const refresh = staged.getByRole("button", {
            name: label("一覧を更新", "Refresh list"),
            exact: true,
          });
          assert.equal(
            await refresh.evaluate(
              (button) => document.activeElement === button,
            ),
            true,
          );
          await staged
            .getByText(
              label("ステージ済みの変更はありません。", "No staged changes."),
              { exact: true },
            )
            .waitFor();
          await page.keyboard.press("Escape");
          await staged.waitFor({ state: "hidden" });
          assert.equal(
            await opener.evaluate(
              (button) => document.activeElement === button,
            ),
            true,
          );
          if (japanese) {
            await stagedMismatch.waitFor({ state: "hidden" });
            git(session.cwd, "add", "--", "rates.txt");
            await opener.press("Enter");
            await prepare.press("Enter");
            assert.equal(await subject.inputValue(), "");
            assert.equal(await body.inputValue(), "");
          }
          assert.equal(commits, 2);
          await page.close();
        }
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    } finally {
      await service.shutdown();
      service.store.db.close();
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
