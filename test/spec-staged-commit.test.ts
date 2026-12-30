import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { z } from "zod";
import { quintLines } from "../specs/quintCli.ts";
import * as gitCli from "../src/modules/git/cli.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";

const operation = z.enum([
  "preview",
  "commit",
  "retry",
  "restart",
  "restage",
  "switchBranch",
  "advanceHead",
  "otherSession",
  "otherReview",
  "otherRequest",
  "otherMessage",
  "cancel",
  "restageDuringCommit",
  "switchDuringCommit",
  "advanceDuringCommit",
  "denied",
  "lostBeforeApply",
  "lostAfterApply",
  "unreadableAfterApply",
]);
const outcome = z.enum([
  "none",
  "previewed",
  "cancelled",
  "committed",
  "failed",
  "unknown",
]);
const history = z
  .array(z.tuple([operation, outcome, z.enum(["unchanged", "updated"])]))
  .min(1);
const replays = z
  .array(history)
  .length(17)
  .parse(
    JSON.parse(
      quintLines("specs/StagedCommit.qnt::StagedCommit", "replayCases").join(
        "\n",
      ),
    ),
  );
const gitVersion = execFileSync("git", ["--version"], { encoding: "utf8" });
const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(gitVersion) ?? [];
const supportsCommitGuard =
  Number(major) > 2 || (Number(major) === 2 && Number(minor) >= 54);
const file = "rules.txt";
const confirmedText = "ステージ済みの版\n";
const worktreeText = "作業中の版\n";
const message = "ステージ済みの版を確定する\n\n確認した本文だけを含める";

function rawGit(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function git(cwd: string, ...args: string[]) {
  return rawGit(cwd, ...args).trimEnd();
}

async function fixture(context: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "grove-staged-commit-model-"));
  const repo = join(dir, "repo");
  vi.stubEnv("ADE_WORKTREES", join(dir, "trees"));
  const database = join(dir, "sessions.sqlite");
  let service = new Service(database, () => {});
  const restart = async () => {
    await service.shutdown();
    service.store.db.close();
    service = new Service(database, () => {});
    return service.api;
  };
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(repo);
  git(repo, "init", "--quiet", "--initial-branch=main", "--template=");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.org");
  git(repo, "config", "commit.gpgSign", "false");
  writeFileSync(join(repo, file), "開始版\n");
  git(repo, "add", "--", file);
  git(repo, ...testGitIdentity, "commit", "-qm", "開始");
  const api = service.api;
  const { id, cwd } = await api.create(repo, "コミットの照合");
  const base = git(cwd, "rev-parse", "HEAD");
  const branch = git(cwd, "symbolic-ref", "HEAD");
  const sibling = await api.create(repo, "別セッション");
  const unrelatedBranch = "refs/heads/unrelated";
  git(cwd, "update-ref", unrelatedBranch, base);
  writeFileSync(join(cwd, file), confirmedText);
  git(cwd, "add", "--", file);
  writeFileSync(join(cwd, file), worktreeText);
  const tree = git(cwd, "write-tree");
  const indexPath = git(
    cwd,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  );
  const review = randomUUID();
  await api.gitStagedChanges(id, review);

  return {
    api,
    id,
    cwd,
    base,
    branch,
    repo,
    sibling,
    unrelatedBranch,
    tree,
    review,
    indexPath,
    restart,
  };
}

type CommitFault =
  | "restageDuringCommit"
  | "switchDuringCommit"
  | "advanceDuringCommit"
  | "denied"
  | "lostBeforeApply"
  | "lostAfterApply"
  | "unreadableAfterApply";

async function commitWithFault<T>(
  cwd: string,
  fault: CommitFault,
  alterCheckout: (() => void) | undefined,
  confirm: () => Promise<T>,
) {
  const runGit = gitCli.git;
  const readLocal = gitCli.gitReadLocalText;
  let injected = false;
  let applied = false;
  let readLost = false;
  const cli = vi
    .spyOn(gitCli, "git")
    .mockImplementation(async (...invocation) => {
      const [directory, command] = invocation;
      if (directory !== cwd || !command.includes("commit"))
        return runGit(...invocation);
      assert.equal(injected, false, "同一の確認でコミットを再実行しました");
      injected = true;
      if (fault === "denied") {
        invocation[3] = "確認後に変わった本文\n";
        return runGit(...invocation);
      }
      if (alterCheckout) {
        alterCheckout();
        return runGit(...invocation);
      }
      if (fault !== "lostBeforeApply") {
        await runGit(...invocation);
        applied = true;
      }
      throw Object.assign(Error("fixture: commit response lost"), {
        killed: true,
        signal: "SIGKILL",
      });
    });
  const read = vi
    .spyOn(gitCli, "gitReadLocalText")
    .mockImplementation((...invocation) => {
      if (
        fault === "unreadableAfterApply" &&
        applied &&
        invocation[0] === cwd
      ) {
        readLost = true;
        return Promise.reject(Error("fixture: ref unavailable"));
      }
      return readLocal(...invocation);
    });
  try {
    const result = await confirm();
    assert.equal(injected, true, "コミット実行の同期点に到達しませんでした");
    if (fault === "unreadableAfterApply") assert.equal(readLost, true);
    return result;
  } finally {
    read.mockRestore();
    cli.mockRestore();
  }
}

test.skipIf(!supportsCommitGuard).for(replays)(
  "Quint のステージ済みコミット履歴 %# を実際の作業ツリーで再生する",
  async (steps, context) => {
    const {
      api,
      id,
      cwd,
      base,
      branch,
      repo,
      sibling,
      unrelatedBranch,
      tree,
      review,
      indexPath,
      restart,
    } = await fixture(context);
    let request: string | undefined;
    let parent = base;
    let index = readFileSync(indexPath);
    const switchBranch = () =>
      git(cwd, "symbolic-ref", "HEAD", unrelatedBranch);
    const advanceHead = () => {
      parent = git(
        cwd,
        "commit-tree",
        base + "^{tree}",
        "-p",
        base,
        "-m",
        "外部の更新",
      );
      git(cwd, "update-ref", branch, parent, base);
    };
    const restage = () => {
      writeFileSync(join(cwd, file), "再ステージした版\n");
      git(cwd, "add", "--", file);
      index = readFileSync(indexPath);
      writeFileSync(join(cwd, file), worktreeText);
    };
    const changes = {
      restageDuringCommit: restage,
      switchDuringCommit: switchBranch,
      advanceDuringCommit: advanceHead,
      denied: undefined,
      lostBeforeApply: undefined,
      lostAfterApply: undefined,
      unreadableAfterApply: undefined,
    } satisfies Record<CommitFault, (() => void) | undefined>;
    let currentApi = api;
    const commit = async (
      session = id,
      listing = review,
      token = request,
      body = message,
    ) => {
      assert.ok(token);
      const result = await currentApi.gitStagedCommit(
        session,
        listing,
        token,
        body,
      );
      if (result.status === "committed")
        assert.equal(result.commit, git(cwd, "rev-parse", branch));
      return result.status;
    };

    for (const [action, expectedOutcome, expectedRef] of steps) {
      let actual: z.infer<typeof outcome> = "none";
      switch (action) {
        case "preview": {
          const pending = currentApi.gitStagedCommitPreview(
            id,
            review,
            message,
          );
          if (expectedOutcome === "failed") {
            await assert.rejects(pending, /ステージが変わりました/);
            actual = "failed";
            break;
          }
          const preview = await pending;
          request = preview.request;
          assert.deepEqual(preview, {
            request,
            branch,
            head: base,
            tree,
            message: message + "\n",
          });
          actual = "previewed";
          break;
        }
        case "restage":
          restage();
          break;
        case "switchBranch":
          switchBranch();
          break;
        case "advanceHead":
          advanceHead();
          break;
        case "cancel":
          currentApi.gitStagedCancel(id, review);
          actual = "cancelled";
          break;
        case "restart":
          currentApi = await restart();
          break;
        case "commit":
        case "retry":
          actual = await commit();
          break;
        case "otherSession":
          actual = await commit(sibling.id);
          break;
        case "otherReview": {
          const replacement = randomUUID();
          await currentApi.gitStagedChanges(id, replacement);
          actual = await commit(id, replacement);
          break;
        }
        case "otherRequest":
          actual = await commit(id, review, randomUUID());
          break;
        case "otherMessage":
          actual = await commit(id, review, request, message + "変更");
          break;
        default:
          actual = await commitWithFault(cwd, action, changes[action], commit);
      }

      assert.equal(actual, expectedOutcome, action);
      const branchHead = git(cwd, "rev-parse", branch);
      if (expectedRef === "updated") {
        assert.equal(git(cwd, "rev-parse", branchHead + "^"), parent, action);
        assert.equal(
          git(cwd, "rev-parse", branchHead + "^{tree}"),
          tree,
          action,
        );
        const commitObject = rawGit(cwd, "cat-file", "commit", branchHead);
        assert.equal(
          commitObject.slice(commitObject.indexOf("\n\n") + 2),
          message + "\n",
          action,
        );
      } else {
        assert.equal(branchHead, parent, action);
      }
      assert.deepEqual(readFileSync(indexPath), index, action);
      assert.equal(readFileSync(join(cwd, file), "utf8"), worktreeText, action);
      assert.equal(git(cwd, "rev-parse", unrelatedBranch), base, action);
      assert.equal(git(repo, "rev-parse", "HEAD"), base, action);
      assert.equal(git(sibling.cwd, "rev-parse", "HEAD"), base, action);
    }
  },
);
