import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
    database,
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

const recoveryOperation = z.enum([
  "preview",
  "commit",
  "restart",
  "retry",
  "ackWrong",
  "ackResult",
  "ackHistory",
  "lostAfterApply",
  "lostBeforeApply",
  "stageNext",
  "ackFirst",
  "knownFailure",
  "reserveFailed",
  "finishRecordFailed",
]);
const recoveryReply = z.enum([
  "none",
  "previewed",
  "committed",
  "failed",
  "unknown",
  "blocked",
  "acknowledged",
  "rejected",
]);
const receiptStatus = z.enum([
  "none",
  "unrecorded",
  "committed",
  "failed",
  "unknown",
]);
const recoveryTrace = z
  .array(
    z.tuple([
      recoveryOperation,
      recoveryReply,
      receiptStatus,
      z.enum(["zero", "one", "two"]),
    ]),
  )
  .min(1);
const recoveryReplays = z
  .array(recoveryTrace)
  .length(6)
  .parse(
    JSON.parse(
      quintLines(
        "specs/StagedCommitRecovery.qnt::StagedCommitRecovery",
        "replayCases",
      ).join("\n"),
    ),
  );

type RecoveryCommit =
  | "commit"
  | "retry"
  | "knownFailure"
  | "lostBeforeApply"
  | "lostAfterApply"
  | "reserveFailed"
  | "finishRecordFailed";
type Confirmation = {
  request: string;
  branch: string;
  head: string;
  tree: string;
};

async function commitWithRecoveryFault<T>(
  operation: RecoveryCommit,
  sqlite: DatabaseSync,
  id: string,
  cwd: string,
  expected: Confirmation,
  confirm: () => Promise<T>,
) {
  const runGit = gitCli.git;
  const readLocal = gitCli.gitReadLocalText;
  let executions = 0;
  const recoveryRow = sqlite.prepare(
    "SELECT request, branch, head, tree, result FROM staged_commit_recovery WHERE sid = ?",
  );
  let recordedAtLaunch: ReturnType<typeof recoveryRow.get>;
  let applied = false;
  const cli = vi
    .spyOn(gitCli, "git")
    .mockImplementation(async (...invocation) => {
      if (invocation[0] !== cwd || !invocation[1].includes("commit"))
        return runGit(...invocation);
      executions++;
      recordedAtLaunch = recoveryRow.get(id);
      if (operation === "knownFailure")
        invocation[3] = "確認後に変わった本文\n";
      if (operation === "lostBeforeApply")
        throw Error("fixture: git response lost before ref update");
      const result = await runGit(...invocation);
      applied = true;
      if (operation === "lostAfterApply")
        throw Error("fixture: git response lost after ref update");
      return result;
    });
  const ref = vi
    .spyOn(gitCli, "gitReadLocalText")
    .mockImplementation((...invocation) => {
      if (operation === "lostAfterApply" && applied && invocation[0] === cwd)
        return Promise.reject(Error("fixture: ref unavailable"));
      return readLocal(...invocation);
    });
  const event =
    operation === "reserveFailed"
      ? "INSERT"
      : operation === "finishRecordFailed"
        ? "UPDATE OF result"
        : undefined;
  try {
    if (event)
      sqlite.exec(`CREATE TRIGGER fail_commit_storage BEFORE ${event} ON staged_commit_recovery
      BEGIN SELECT RAISE(ABORT, 'fixture: staged commit storage failure'); END`);
    const result = await confirm();
    const expectExecution =
      operation !== "reserveFailed" && operation !== "retry";
    assert.equal(executions, Number(expectExecution), operation);
    if (expectExecution) {
      assert.deepEqual(
        { ...recordedAtLaunch },
        {
          request: expected.request,
          branch: expected.branch,
          head: expected.head,
          tree: expected.tree,
          result: null,
        },
        "Git の起動前に SQLite に対象の確認を保存する",
      );
    }
    return result;
  } finally {
    if (event) sqlite.exec("DROP TRIGGER IF EXISTS fail_commit_storage");
    ref.mockRestore();
    cli.mockRestore();
  }
}

test.skipIf(!supportsCommitGuard).for(recoveryReplays)(
  "Quint のコミット結果確認履歴 %# を実際の SQLite と Git で再生する",
  async (steps, context) => {
    const {
      api,
      database,
      id,
      cwd,
      branch,
      base,
      repo,
      sibling,
      indexPath,
      restart,
    } = await fixture(context);
    const sqlite = new DatabaseSync(database);
    context.onTestFinished(() => sqlite.close());
    let currentApi = api;
    let currentReview = "";
    let index = readFileSync(indexPath);
    let stagedTree = git(cwd, "write-tree");
    const confirmations: Confirmation[] = [];
    const unrelatedRequest = randomUUID();

    for (const [
      action,
      expectedReply,
      expectedReceipt,
      expectedWrites,
    ] of steps) {
      let response: z.infer<typeof recoveryReply> = "none";
      if (action === "preview") {
        currentReview = randomUUID();
        await currentApi.gitStagedChanges(id, currentReview);
        const preview = currentApi.gitStagedCommitPreview(
          id,
          currentReview,
          message,
        );
        if (expectedReply === "blocked") {
          await assert.rejects(preview, /前のコミットの結果を確認してください/);
          response = "blocked";
        } else {
          const { request, branch: target, head, tree } = await preview;
          assert.equal(target, branch);
          assert.equal(head, git(cwd, "rev-parse", branch));
          assert.equal(tree, stagedTree);
          confirmations.push({
            request,
            branch: target,
            head,
            tree,
          });
          response = "previewed";
        }
      } else if (action === "restart") {
        currentApi = await restart();
      } else if (action === "stageNext") {
        writeFileSync(join(cwd, file), "次にステージした版\n");
        git(cwd, "add", "--", file);
        stagedTree = git(cwd, "write-tree");
        index = readFileSync(indexPath);
        writeFileSync(join(cwd, file), worktreeText);
      } else if (
        action === "ackResult" ||
        action === "ackHistory" ||
        action === "ackWrong" ||
        action === "ackFirst"
      ) {
        const request =
          action === "ackWrong"
            ? unrelatedRequest
            : action === "ackFirst"
              ? confirmations[0]?.request
              : confirmations.at(-1)?.request;
        assert.ok(request);
        const mode = action === "ackResult" ? "result" : "history";
        const confirmed = await currentApi.gitStagedCommitAcknowledge(
          id,
          request,
          mode,
        );
        response = confirmed ? "acknowledged" : "rejected";
      } else {
        const approval =
          action === "retry" ? confirmations[0] : confirmations.at(-1);
        assert.ok(approval);
        const reply = await commitWithRecoveryFault(
          action,
          sqlite,
          id,
          cwd,
          approval,
          () =>
            currentApi.gitStagedCommit(
              id,
              currentReview,
              approval.request,
              message,
            ),
        );
        response =
          reply.status === "failed" && reply.reason === "recovery-pending"
            ? "blocked"
            : reply.status;
      }

      assert.equal(response, expectedReply, action);
      const receipt = await currentApi.gitStagedCommitRecovery(id);
      assert.equal(
        receipt ? (receipt.result?.status ?? "unrecorded") : "none",
        expectedReceipt,
        action,
      );
      if (receipt) {
        const approval = confirmations.at(-1);
        assert.ok(approval);
        assert.deepEqual(
          {
            request: receipt.request,
            branch: receipt.branch,
            head: receipt.head,
            tree: receipt.tree,
          },
          {
            request: approval.request,
            branch: approval.branch,
            head: approval.head,
            tree: approval.tree,
          },
          action,
        );
        if (receipt.result?.status === "committed")
          assert.equal(
            receipt.result.commit,
            git(cwd, "rev-parse", branch),
            action,
          );
      }
      const count = { zero: 0, one: 1, two: 2 }[expectedWrites];
      assert.equal(
        Number(git(cwd, "rev-list", "--count", base + ".." + branch)),
        count,
        action,
      );
      assert.deepEqual(readFileSync(indexPath), index, action);
      assert.equal(readFileSync(join(cwd, file), "utf8"), worktreeText, action);
      assert.equal(git(repo, "rev-parse", "HEAD"), base, action);
      assert.equal(git(sibling.cwd, "rev-parse", "HEAD"), base, action);
    }
  },
);

const launcherOperation = z.enum([
  "startBeforeLock",
  "startAfterPermit",
  "stopParent",
  "reopen",
  "ready",
  "ackHistory",
  "release",
]);
const launcherReply = z.enum([
  "none",
  "ready",
  "waiting",
  "acknowledged",
  "rejected",
]);
const launcherReplays = z
  .array(
    z
      .array(
        z.tuple([
          launcherOperation,
          launcherReply,
          z.enum(["none", "pending"]),
          z.enum(["unchanged", "updated"]),
        ]),
      )
      .min(1),
  )
  .length(2)
  .parse(
    JSON.parse(
      quintLines(
        "specs/StagedCommitLauncher.qnt::StagedCommitLauncher",
        "replayCases",
      ).join("\n"),
    ),
  );

function startLauncherReplay(
  database: string,
  repository: string,
  session: string,
  indexPath: string,
  pauseBeforeLock: boolean,
) {
  const scratch = dirname(database);
  const bin = join(scratch, "bin");
  const hooks = join(scratch, "hooks");
  const linkWitness = join(scratch, "launcher-link");
  const gitStarted = join(scratch, "launcher-git-started");
  const release = join(scratch, "launcher-release");
  const indexLock = indexPath + ".lock";
  const realLn = execFileSync("sh", ["-c", "command -v ln"], {
    encoding: "utf8",
  }).trim();
  mkdirSync(bin);
  mkdirSync(hooks);
  git(repository, "config", "core.hooksPath", hooks);
  writeFileSync(
    join(bin, "ln"),
    `#!/bin/sh
set -eu
if [ "$#" -eq 2 ] && [ "$2" = "$GROVE_REPLAY_LOCK" ]; then
  printf '%s\\n' "$1" > "$GROVE_REPLAY_LINK"
  if [ "$GROVE_REPLAY_PAUSE_BEFORE_LOCK" = 1 ]; then
    while [ ! -e "$GROVE_REPLAY_RELEASE" ]; do sleep 0.02; done
  fi
fi
exec "$GROVE_REPLAY_LN" "$@"
`,
    { mode: 0o700 },
  );
  writeFileSync(
    join(hooks, "pre-commit"),
    `#!/bin/sh
set -eu
: > "$GROVE_REPLAY_GIT_STARTED"
while [ ! -e "$GROVE_REPLAY_RELEASE" ]; do sleep 0.02; done
`,
    { mode: 0o700 },
  );
  const serviceModule = new URL("../src/service.ts", import.meta.url);
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
    import { randomUUID } from "node:crypto";
    import { Service } from ${JSON.stringify(serviceModule.href)};
    const [database, id, message] = process.argv.slice(1);
    const service = new Service(database, () => {});
    const review = randomUUID();
    await service.api.gitStagedChanges(id, review);
    const { request } = await service.api.gitStagedCommitPreview(id, review, message);
    await service.api.gitStagedCommit(id, review, request, message);
  `,
      database,
      session,
      message,
    ],
    {
      env: {
        ...process.env,
        PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter),
        GROVE_REPLAY_LN: realLn,
        GROVE_REPLAY_LOCK: indexLock,
        GROVE_REPLAY_LINK: linkWitness,
        GROVE_REPLAY_GIT_STARTED: gitStarted,
        GROVE_REPLAY_RELEASE: release,
        GROVE_REPLAY_PAUSE_BEFORE_LOCK: pauseBeforeLock ? "1" : "0",
      },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  const exited = once(child, "exit");
  const checkpoint = pauseBeforeLock ? linkWitness : gitStarted;
  const waitStopped = async () => {
    if (existsSync(linkWitness)) {
      const witness = readFileSync(linkWitness, "utf8").trimEnd();
      assert.ok(witness);
      await vi.waitFor(() => assert.equal(existsSync(witness), false), {
        timeout: 5_000,
      });
    }
  };
  return {
    child,
    exited,
    checkpoint,
    gitStarted,
    indexLock,
    waitStopped,
    release: () => writeFileSync(release, ""),
  };
}

test
  .skipIf(!supportsCommitGuard || process.platform !== "linux")
  .for(launcherReplays)(
  "Quint のコミット監督の再起動履歴 %# を実プロセスで再生する",
  { timeout: 15_000 },
  async (steps, context) => {
    const {
      api,
      database,
      id,
      cwd,
      branch,
      base,
      tree,
      repo,
      indexPath,
      restart,
    } = await fixture(context);
    const pauseBeforeLock = steps[0]?.[0] === "startBeforeLock";
    const launch = startLauncherReplay(
      database,
      repo,
      id,
      indexPath,
      pauseBeforeLock,
    );
    const originalIndex = readFileSync(indexPath);
    let currentApi = api;
    let request: string | undefined;
    try {
      for (const [action, expectedReply, receipt, ref] of steps) {
        let reply: z.infer<typeof launcherReply> = "none";
        switch (action) {
          case "startBeforeLock":
          case "startAfterPermit": {
            await vi.waitFor(
              () => {
                assert.equal(launch.child.exitCode, null);
                assert.equal(launch.child.signalCode, null);
                assert.equal(existsSync(launch.checkpoint), true);
              },
              { timeout: 5_000 },
            );
            assert.equal(existsSync(launch.indexLock), !pauseBeforeLock);
            request = (await currentApi.gitStagedCommitRecovery(id))?.request;
            assert.ok(request);
            break;
          }
          case "stopParent":
            assert.equal(launch.child.kill("SIGKILL"), true);
            assert.deepEqual(await launch.exited, [null, "SIGKILL"]);
            break;
          case "reopen":
            currentApi = await restart();
            break;
          case "ready":
            reply = (await currentApi.gitStagedCommitRecoveryReady(id))
              ? "ready"
              : "waiting";
            break;
          case "ackHistory":
            assert.ok(request);
            reply = (await currentApi.gitStagedCommitAcknowledge(
              id,
              request,
              "history",
            ))
              ? "acknowledged"
              : "rejected";
            break;
          case "release":
            launch.release();
            await launch.waitStopped();
            assert.equal(existsSync(launch.indexLock), false);
            assert.equal(existsSync(launch.gitStarted), !pauseBeforeLock);
            break;
        }
        assert.equal(reply, expectedReply, action);
        const pending = await currentApi.gitStagedCommitRecovery(id);
        assert.deepEqual(
          pending,
          receipt === "pending" ? { request, branch, head: base, tree } : null,
          action,
        );
        const count = ref === "updated" ? "1" : "0";
        assert.equal(
          git(cwd, "rev-list", "--count", base + ".." + branch),
          count,
          action,
        );
        assert.deepEqual(readFileSync(indexPath), originalIndex, action);
        assert.equal(
          readFileSync(join(cwd, file), "utf8"),
          worktreeText,
          action,
        );
        if (ref === "updated")
          assert.equal(git(cwd, "rev-parse", branch + "^{tree}"), tree, action);
      }
    } finally {
      if (launch.child.exitCode === null && launch.child.signalCode === null)
        launch.child.kill("SIGKILL");
      launch.release();
      await launch.exited;
      await launch.waitStopped();
    }
  },
);
