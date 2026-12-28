import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import { logger } from "../src/platform/logger.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "../test/fixtures/gitIdentity.ts";
import { installGitHubReviewReceiver } from "./fixtures/githubDeliveryCli.ts";

const version = z.enum(["first", "edited"]);
const crashOperation = z.enum([
  "crashChecking",
  "crashBeforeApply",
  "crashAfterApply",
  "crashBeforeAcknowledge",
]);
const operation = z.enum([
  ...crashOperation.options,
  "beginFirst",
  "beginEdited",
  "success",
  "lostAfterApply",
  "lostBeforeApply",
  "differentHead",
  "differentRepository",
  "differentAccount",
  "restart",
  "wrongSession",
  "oldReceipt",
  "confirmApplied",
  "confirmNotApplied",
]);
const expectation = z
  .tuple([
    operation,
    z.enum(["started", "success", "lost", "rejected", "reopened", "confirmed"]),
    z.enum(["first", "edited", "none"]),
    z.enum(["applied", "notApplied"]),
    z.enum(["applied", "notApplied"]),
  ])
  .rest(z.enum(["firstApplied", "firstLost", "editedApplied", "editedLost"]));
const trace = z.array(expectation).min(1);
type Trace = z.infer<typeof trace>;
type Version = z.infer<typeof version>;
type SendReply =
  | { reply: "success"; receipt: string }
  | { reply: "lost" | "rejected" };

const drafts = {
  first: {
    version: "9e3fc892-c651-4b81-99dc-7ffcd580df55",
    body: "既存の設定を保ってください",
  },
  edited: {
    version: "b27733ec-e747-402e-89b3-790f02b4629c",
    body: "既存の設定を保ち、復元も確認してください",
  },
};
const repository = "grove-test/review-delivery";
const pull = 12;
const account = 25;
const preflightTimeoutMs = 5_000;

async function waitForCheckpoint(
  reached: () => boolean,
  label: string,
  signal?: AbortSignal,
) {
  const deadline = Date.now() + preflightTimeoutMs;
  while (!reached()) {
    assert(Date.now() < deadline, `${label} の同期点に到達しませんでした`);
    await wait(10, undefined, { signal });
  }
}

async function crashReview(
  operation: z.infer<typeof crashOperation>,
  receiver: ReturnType<typeof installGitHubReviewReceiver>,
  input: { database: string; id: string; base: string; head: string },
  label: string,
) {
  const modes = {
    crashChecking: "hold",
    crashBeforeApply: "holdBeforeApply",
    crashAfterApply: "holdAfterApply",
    crashBeforeAcknowledge: "success",
  };
  const previousChecks = receiver.preflightCount();
  const previousPosts = receiver.posts().length;
  const previousStops = receiver.stoppedCount();
  receiver.release(modes[operation]);
  const child = fork(
    join(import.meta.dirname, "fixtures", "githubDeliveryService.ts"),
    [
      input.database,
      input.id,
      repository,
      String(pull),
      input.base,
      input.head,
      String(account),
      drafts.first.version,
      drafts.first.body,
    ],
    { execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] },
  );
  const exited = once(child, "exit");
  let responseReturned = false;
  child.on("message", (message) => {
    if (message === "reviewReturned") responseReturned = true;
  });
  let reached = false;
  try {
    await waitForCheckpoint(() => {
      assert(
        child.exitCode === null && child.signalCode === null,
        `${label} の Service が同期点より前に終了しました`,
      );
      if (operation === "crashBeforeAcknowledge") return responseReturned;
      if (operation === "crashChecking")
        return receiver.preflightCount() > previousChecks;
      return receiver.posts().length > previousPosts;
    }, label);
    reached = true;
    assert(child.kill("SIGKILL"), label);
    assert.deepEqual(await exited, [null, "SIGKILL"], label);
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
    await exited;
    receiver.release("stopFixture");
    if (reached && operation !== "crashBeforeAcknowledge")
      await waitForCheckpoint(
        () => receiver.stoppedCount() > previousStops,
        label,
      );
  }
}

async function replayTrace(scratch: string, steps: Trace, scenario: number) {
  const repo = join(scratch, "local");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "-q", "--template=", repo);
  git("-C", repo, ...testGitIdentity, "commit", "--allow-empty", "-qm", "base");
  const base = git("-C", repo, "rev-parse", "HEAD");
  git("-C", repo, ...testGitIdentity, "commit", "--allow-empty", "-qm", "head");
  const head = git("-C", repo, "rev-parse", "HEAD");
  git(
    "-C",
    repo,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  );
  const receiver = installGitHubReviewReceiver(
    scratch,
    repository,
    pull,
    base,
    head,
    account,
  );
  process.env.PATH = [receiver.bin, process.env.PATH].join(delimiter);

  const database = join(scratch, "sessions.sqlite");
  let service = new Service(database, () => {});
  let sending: Promise<SendReply> | undefined;
  let oldReceipt: string | undefined;
  const requests = new Set<Promise<SendReply>>();
  try {
    const { id } = await service.api.create(repo, "設定のレビュー");
    const other = await service.api.create(repo, "別の作業");

    async function send(selected: Version, label: string) {
      if (!sending) receiver.release("hold");
      const before = receiver.preflightCount();
      const draft = drafts[selected];
      const request = service.api
        .githubExecute(
          id,
          repository,
          {
            kind: "review",
            number: pull,
            baseSha: base,
            headSha: head,
            event: "COMMENT",
            body: draft.body,
          },
          account,
          draft.version,
        )
        .then(
          (response): SendReply => {
            assert.match(response.result, /#12 .+\(321\)/, label);
            return { reply: "success", receipt: response.receipt };
          },
          (error: unknown): SendReply => {
            if (String(error).includes("GitHub に接続できませんでした"))
              return { reply: "lost" };
            assert.match(
              String(error),
              /直前の操作|反映済み|PR の版または状態|アカウントが変わりました/,
              label,
            );
            return { reply: "rejected" };
          },
        );
      requests.add(request);
      const polling = new AbortController();
      const preflight = waitForCheckpoint(
        () => receiver.preflightCount() > before,
        label,
        polling.signal,
      ).then(() => ({ reply: "started" }) as const);
      try {
        const result = await Promise.race([request, preflight]);
        if (result.reply === "started") {
          assert(!sending, `${label} が送信中のレビューを追い越しました`);
          sending = request;
        }
        return result.reply;
      } finally {
        polling.abort();
      }
    }

    for (const [
      index,
      [action, reply, pending, first, edited, ...posts],
    ] of steps.entries()) {
      const label = `GitHub 送達履歴 ${scenario + 1}/${index + 1} (${action})`;
      let observedReply: string;
      let returnedReceipt: string | undefined;
      const crash = crashOperation.safeParse(action);
      if (crash.success) {
        assert(!sending, label);
        await service.shutdown();
        service.store.db.close();
        await crashReview(
          crash.data,
          receiver,
          { database, id, base, head },
          label,
        );
        service = new Service(database, () => {});
        observedReply = "reopened";
      } else if (action === "beginFirst" || action === "beginEdited") {
        observedReply = await send(
          action === "beginFirst" ? "first" : "edited",
          label,
        );
      } else if (action === "restart") {
        assert(!sending, label);
        await service.shutdown();
        service.store.db.close();
        service = new Service(database, () => {});
        observedReply = "reopened";
      } else if (
        action === "wrongSession" ||
        action === "oldReceipt" ||
        action === "confirmApplied" ||
        action === "confirmNotApplied"
      ) {
        const status = await service.api.githubLocal(id);
        const receipt = action === "oldReceipt" ? oldReceipt : status.uncertain;
        assert(receipt, `${label} に確認記録がありません`);
        try {
          service.api.githubAcknowledge(
            action === "wrongSession" ? other.id : id,
            receipt,
            action !== "confirmNotApplied",
          );
          oldReceipt = receipt;
          observedReply = "confirmed";
        } catch (error) {
          assert.match(String(error), /確認対象が変わりました/, label);
          observedReply = "rejected";
        }
      } else {
        assert(sending, `${label} に実行中の送信がありません`);
        receiver.release(action);
        const result = await sending;
        sending = undefined;
        observedReply = result.reply;
        if (result.reply === "success") returnedReceipt = result.receipt;
      }
      assert.equal(observedReply, reply, label);

      const status = await service.api.githubLocal(id);
      assert("appliedVersions" in status, label);
      assert.equal(status.uncertain !== undefined, pending !== "none", label);
      assert.equal(
        status.draftVersion,
        pending === "none" ? undefined : drafts[pending].version,
        label,
      );
      if (returnedReceipt !== undefined)
        assert.equal(status.uncertain, returnedReceipt, label);
      assert.deepEqual(
        status.appliedVersions.toSorted(),
        [
          ...(first === "applied" ? [drafts.first.version] : []),
          ...(edited === "applied" ? [drafts.edited.version] : []),
        ].toSorted(),
        label,
      );
      const otherStatus = await service.api.githubLocal(other.id);
      assert.equal(otherStatus.uncertain, undefined, label);
      assert("appliedVersions" in otherStatus, label);
      assert.deepEqual(otherStatus.appliedVersions, [], label);
      assert.deepEqual(
        receiver.posts(),
        posts.map((post) => ({
          endpoint: `/repos/${repository}/pulls/${pull}/reviews`,
          method: "POST",
          account,
          body: {
            event: "COMMENT",
            commit_id: head,
            body: post.startsWith("first")
              ? drafts.first.body
              : drafts.edited.body,
          },
          applied: post.endsWith("Applied"),
        })),
        label,
      );
    }
  } finally {
    receiver.release("differentHead");
    await Promise.allSettled(requests);
    if (service.store.db.isOpen) {
      await service.shutdown();
      service.store.db.close();
    }
  }
}

export async function replayGitHubDelivery(data: unknown) {
  const scenarios = z.array(trace).length(10).parse(data);
  for (const [index, steps] of scenarios.entries()) {
    const scratch = mkdtempSync(join(tmpdir(), "grove-delivery-"));
    const env = {
      PATH: process.env.PATH,
      GH_TOKEN: process.env.GH_TOKEN,
      GITHUB_TOKEN: process.env.GITHUB_TOKEN,
      GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      ADE_WORKTREES: process.env.ADE_WORKTREES,
    };
    try {
      delete process.env.GH_TOKEN;
      delete process.env.GITHUB_TOKEN;
      process.env.GH_CONFIG_DIR = join(scratch, "gh-config");
      process.env.GIT_CONFIG_NOSYSTEM = "1";
      process.env.GIT_CONFIG_GLOBAL = join(scratch, "gitconfig");
      process.env.ADE_WORKTREES = join(scratch, "trees");
      await replayTrace(scratch, steps, index);
    } finally {
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  logger.info(
    `GitHub 送達の${scenarios.length}履歴・${scenarios.reduce((count, steps) => count + steps.length, 0)}操作で Quint、Service、SQLite、gh の受信記録が一致`,
  );
}
