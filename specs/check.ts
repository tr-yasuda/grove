import { shouldClearDraft } from "../ui/features/github/useGitHubDraft.ts";
import { hasSubscription } from "../src/modules/claude/auth.ts";
import {
  recoveredPromptStatus,
  submissionResult,
} from "../ui/features/activity/submissionResult.ts";
import { typecheckQuint, quintLines } from "./quintCli.ts";
import { replayTerminalFlow } from "./terminalFlow.ts";
import { classifyFailedWrite } from "../ui/features/editor/writeReceipt.ts";
import { replayReviewAnchors } from "./reviewAnchor.ts";
import { replayReloads } from "./reload.ts";
import { replayAnswerOwnership } from "./answerOwnership.ts";
import { replayPermissions } from "./permissions.ts";
import { replayGitHubDelivery } from "./githubDelivery.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { phases, sessionEvents } from "../src/modules/sessions/lifecycle.ts";
import { logger } from "../src/platform/logger.ts";
import { Store } from "../src/store.ts";

const models = {
  StagedCommitLauncher: {
    distinct: 97,
    generated: 305,
    depth: 12,
    faults: {
      withoutPermit: "NoUpdateAfterAcknowledgement",
      earlyPermit: "NoUpdateAfterAcknowledgement",
      ignoreLock: "NoUpdateAfterAcknowledgement",
    },
  },
  StagedCommitRecovery: {
    distinct: 132,
    generated: 538,
    depth: 16,
    faults: {
      earlyLaunch: "RecordBeforeGit",
      forgetReceipt: "RetainUntilAcknowledged",
      foreignAck: "ExactAcknowledgement",
      unknownAck: "ExactAcknowledgement",
      activeAck: "ExactAcknowledgement",
      ignoreRecovery: "PendingBlocksPreview",
    },
  },
  StagedCommit: {
    distinct: 82,
    generated: 336,
    depth: 9,
    faults: {
      wrongRequest: "OnlyConfirmedSnapshot",
      uncheckedIndex: "OnlyConfirmedSnapshot",
      uncheckedRef: "OnlyConfirmedSnapshot",
      uncheckedCandidate: "OnlyConfirmedSnapshot",
      replay: "NoDoubleCommit",
      assumedSuccess: "SuccessRequiresRefUpdate",
    },
  },
  GitHubDelivery: {
    distinct: 169,
    generated: 426,
    depth: 10,
    faults: {
      skip: "Revalidate",
      retry: "NoReplay",
      earlyClear: "ExactConfirmation",
      foreign: "ExactConfirmation",
      volatileReceipt: "ExactConfirmation",
    },
  },
  Provider: {
    distinct: 22,
    generated: 34,
    depth: 4,
    faults: {
      forget: "WrongProvider",
      fallback: "Billing",
      staleCheckout: "SameCheckout",
    },
  },
  Submission: {
    distinct: 54,
    generated: 108,
    depth: 6,
    faults: {
      samePage: "OriginViewOnly",
      late: "OriginViewOnly",
      sameText: "SubmittedDraftOnly",
      unmount: "SubmittedDraftOnly",
      review: "SubmittedDraftOnly",
      lost: "SubmittedDraftOnly",
    },
  },
  TerminalFlow: {
    distinct: 9,
    generated: 34,
    depth: 5,
    faults: {
      stuck: "Reconnect",
      cross: "Independent",
      foreign: "CurrentReceipt",
      stale: "CurrentReceipt",
      reattach: "CurrentReceipt",
    },
  },
  Reload: {
    faults: { overtake: "ReadAfterSave", discard: "PreserveUndo" },
  },
  AngularTemplate: {
    distinct: 48,
    generated: 111,
    depth: 5,
    faults: {
      late: "CurrentViewOnly",
      unowned: "ConfirmedLocalOwner",
      replaced: "ConfirmedLocalOwner",
    },
  },
  LanguageServer: {
    distinct: 1424,
    generated: 4047,
    depth: 19,
    faults: {
      auto: "ExplicitOwnedStart",
      ownership: "ExplicitOwnedStart",
      stale: "CurrentDraftOnly",
      staleProject: "CurrentDraftOnly",
      premature: "ExitedBeforeReconnect",
    },
  },
  JavaProjectBuild: {
    distinct: 33,
    generated: 71,
    depth: 5,
    faults: {
      approval: "ExactBuildApproval",
      recheck: "ExactBuildApproval",
      late: "CurrentBuildOnly",
      forgetUnknown: "UnknownRequiresReconnect",
    },
  },
  SearchGesture: {
    distinct: 62,
    generated: 112,
    depth: 3,
    faults: {
      ime: "OnlyDoubleShift",
      blur: "OnlyDoubleShift",
      modified: "OnlyDoubleShift",
      other: "OnlyDoubleShift",
      reverse: "OnlyDoubleShift",
      inclusive: "OnlyDoubleShift",
      disabled: "OnlyDoubleShift",
    },
  },
  Recovery: {
    distinct: 768,
    generated: 1154,
    depth: 12,
    faults: {
      prompt: "ExactDrafts",
      review: "ExactDrafts",
      editor: "ExactDrafts",
      sticky: "SessionIsolation",
      foreign: "SessionIsolation",
      skip: "InterruptBoth",
      replay: "RejectOldReplies",
      revive: "ExpireApprovals",
      wrongSelection: "RestoreSelection",
      autoSubmit: "NoImplicitSubmission",
    },
  },
  EditorSave: {
    distinct: 66,
    generated: 176,
    depth: 7,
    faults: {
      blind: "ReadBackRequired",
      forgetUndo: "NoLostEdit",
      autoRetry: "ExplicitRetry",
    },
  },
  AnswerOwnership: {
    distinct: 48,
    generated: 97,
    depth: 5,
    faults: {
      trustGit: "SameCheckout",
      skipOwner: "SameCheckout",
      reuseId: "ExactRequest",
      lateReply: "NoLateReply",
      doubleReply: "SingleDecision",
      stopForeign: "NoForeignStop",
    },
  },
  ReviewAnchor: {
    distinct: 60,
    generated: 96,
    depth: 5,
    faults: {
      anyLine: "ExactExcerpt",
      relocate: "FixedLine",
      fileOnly: "ExactTree",
      followTip: "PinnedBase",
      rejectMove: "AcceptPinned",
      skipRecheck: "ExactTree",
    },
  },
  Sessions: {
    distinct: 1816,
    generated: 5673,
    depth: 12,
    faults: {
      share: "UniqueWorktree",
      duplicate: "OneTurn",
      foreign: "NoForeignOrStaleReply",
      replay: "NoForeignOrStaleReply",
      skipRecovery: "Consistent",
    },
  },
  Reviews: {
    distinct: 74,
    generated: 167,
    depth: 10,
    faults: {
      lateStart: "Cancellation",
      stale: "ExactTarget",
      unconfirmed: "FreshConsent",
      splitCommit: "AtomicDelivery",
      waitForExit: "AtomicDelivery",
      forget: "AtomicDelivery",
    },
  },
  Permissions: {
    distinct: 64,
    generated: 96,
    depth: 3,
    faults: {
      unavailable: "OnlyOffered",
      escalation: "NoExcess",
      sticky: "TurnOnly",
    },
  },
};

async function verify(model: keyof typeof models) {
  const spec = `specs/${model}.qnt`;
  const profile = models[model];
  const checksStagedCommitOutcomes =
    model === "StagedCommit" ||
    model === "StagedCommitRecovery" ||
    model === "StagedCommitLauncher";
  typecheckQuint(spec);
  const checks = Object.entries(profile.faults);
  // REPL の数値・真偽値・文字列のリストだけを JSON として受け取る。
  // 故障時は同じ最短距離で複数の不変条件が同時に破れることがある。
  const result = quintLines(
    `${spec}::${model}`,
    'val normal = check("none")',
    ...(model === "LanguageServer"
      ? [
          "val java = checkJavaSource(false)",
          'val hierarchy = checkHierarchy("none")',
        ]
      : []),
    "List(normal.seen.size(),normal.generated,normal.depth,normal.frontier.size(),normal.failures.size())",
    ...checks.map(
      ([fault, invariant]) =>
        `check("${fault}").failures.contains("${invariant}")`,
    ),
    ...(model === "Provider" ? ["cases(normal.seen)"] : []),
    ...(model === "Sessions" ? ["recoveries(normal.seen)"] : []),
    ...(model === "GitHubDelivery" ? ["earlyClearReplays", "replayCases"] : []),
    ...(model === "Submission" ? ["decisions(normal.seen)"] : []),
    ...(model === "TerminalFlow" ? ["transitions(normal.seen)"] : []),
    ...(model === "EditorSave" ? ["observations(normal.seen)"] : []),
    ...(model === "Permissions" ? ["replyCases"] : []),
    ...(model === "Recovery" ? ["covered(normal.seen)"] : []),
    ...(checksStagedCommitOutcomes ? ["reachableOutcomes(normal.seen)"] : []),
    ...(model === "AnswerOwnership"
      ? ["reachable(normal.seen)", "replayCases"]
      : []),
    ...(model === "ReviewAnchor" ? ["anchorCases(normal.seen)"] : []),
    ...(model === "Reload" ? ["reloadScenarios"] : []),
    ...(model === "LanguageServer" || model === "JavaProjectBuild"
      ? ["reachable(normal.seen)"]
      : []),
    ...(model === "LanguageServer"
      ? [
          "List(java.seen.size(),java.generated,java.depth,java.frontier.size(),java.failures.size())",
          "javaSourceReceipts(java.seen)",
          'checkJavaSource(true).failures.contains("CurrentDefinitionOnly")',
          "List(hierarchy.seen.size(),hierarchy.generated,hierarchy.depth,hierarchy.frontier.size(),hierarchy.failures.size())",
          "hierarchyReceipts(hierarchy.seen)",
          ...["search", "parent", "cancel"].map(
            (fault) =>
              `checkHierarchy("${fault}").failures.contains("CurrentBranchOnly")`,
          ),
        ]
      : []),
  );
  const count = z.number().int().nonnegative();
  const [distinct, generated, depth, frontier, failureCount] = z
    .tuple([count, count, count, count, count])
    .parse(JSON.parse(result.shift() ?? ""));
  assert.equal(failureCount, 0, `${model} に不変条件違反があります`);
  assert.equal(frontier, 0, `${model} の未展開状態が残っています`);
  if ("distinct" in profile)
    assert.deepEqual(
      [distinct, generated, depth],
      [profile.distinct, profile.generated, profile.depth],
      `${model} の探索結果が不一致`,
    );
  logger.info(
    `${model} の全${distinct}状態を検査（生成${generated}、深さ${depth}）`,
  );
  for (const [fault, invariant] of checks) {
    assert.equal(
      result.shift(),
      "true",
      `${model} で ${fault} に対する ${invariant} の反例がありません`,
    );
    logger.info(`故障 ${fault} を検出（${invariant}）`);
  }
  if (checksStagedCommitOutcomes)
    assert.equal(
      result.shift(),
      "true",
      `${model} の必要な結果に到達できません`,
    );
  if (model === "LanguageServer" || model === "JavaProjectBuild")
    assert.equal(
      result.shift(),
      "true",
      "言語サーバーの成功・失効経路が不足しています",
    );
  if (model === "LanguageServer") {
    assert.deepEqual(JSON.parse(result.shift() ?? ""), [8, 16, 4, 0, 0]);
    assert.deepEqual(JSON.parse(result.shift() ?? ""), ["source", "stale"]);
    assert.equal(
      result.shift(),
      "true",
      "古い定義の本文を表示する反例がありません",
    );
    assert.deepEqual(JSON.parse(result.shift() ?? ""), [23, 52, 6, 0, 0]);
    assert.deepEqual(JSON.parse(result.shift() ?? ""), [
      "calls",
      "stale",
      "stale",
      "stale",
      "stale",
      "stale",
    ]);
    for (const cause of ["再検索", "親の変更", "取消"])
      assert.equal(
        result.shift(),
        "true",
        `${cause}後の古い階層を受理する反例がありません`,
      );
  }
  if (model === "GitHubDelivery") {
    assert.equal(
      result.shift(),
      "true",
      "確認記録を早期に消す故障が再起動後の重複送信に至りません",
    );
    const recovery = z
      .array(z.tuple([z.boolean(), z.boolean(), z.boolean()]))
      .length(4)
      .parse(
        JSON.parse(quintLines(`${spec}::${model}`, "recoveryCases").join("\n")),
      );
    for (const [applied, same, clear] of recovery)
      assert.equal(
        shouldClearDraft(applied, "sent", same ? "sent" : "edited"),
        clear,
      );
    await replayGitHubDelivery(JSON.parse(result.join("\n")));
  } else if (model === "Provider") {
    const cases = z
      .array(z.tuple([z.enum(["codex", "claude"]), z.string(), z.string()]))
      .length(6)
      .parse(JSON.parse(result.join("\n")));
    const store = new Store(":memory:");
    try {
      for (const [provider, auth, expected] of cases) {
        const id = provider + auth;
        store.add({
          id,
          provider,
          cwd: id,
          repo: id,
          base: "base",
          name: id,
          state: "ready",
          archived: 0,
        });
        const actual = store.get(id).provider;
        const status = {
          loggedIn: auth !== "unknown",
          apiProvider: "firstParty",
          authMethod: auth === "subscription" ? "claude.ai" : "api_key",
        };
        assert.equal(
          actual === "claude" && !hasSubscription(status) ? "" : actual,
          expected,
        );
      }
    } finally {
      store.db.close();
    }
  } else if (model === "Sessions") replay(JSON.parse(result.join("\n")));
  else if (model === "Submission") {
    const flag = z.boolean();
    const decisions = z
      .array(z.tuple([flag, flag, flag, flag, flag, flag]))
      .parse(JSON.parse(result.join("\n")));
    assert.equal(
      new Set(decisions.map((row) => JSON.stringify(row.slice(0, 4)))).size,
      2 ** 4,
    );
    for (const [
      prompt,
      accepted,
      draftUnchanged,
      viewUnchanged,
      clearDraft,
      followLatest,
    ] of decisions)
      assert.deepEqual(
        submissionResult(
          prompt ? "prompt" : "review",
          accepted,
          draftUnchanged,
          viewUnchanged,
        ),
        { clearDraft, followLatest },
      );
    logger.info("送信完了時の下書き・閲覧位置の16通りでQuintと実装が一致");
    const recoveryCases = z
      .array(
        z.tuple([
          z.enum(["current", "previous", "none"]),
          z.enum(["accepted", "unconfirmed"]),
          z.enum(["draft", "cleared", "deliveryUnknown"]),
        ]),
      )
      .parse(
        JSON.parse(quintLines(`${spec}::${model}`, "recoveryCases").join("\n")),
      );
    assert.equal(recoveryCases.length, 6);
    for (const [marker, receipt, state] of recoveryCases)
      assert.equal(
        recoveredPromptStatus(marker === "current", receipt === "accepted"),
        state,
      );
    logger.info("受付記録と下書きの版の6通りでQuintと実装が一致");
  } else if (model === "Permissions")
    replayPermissions(JSON.parse(result.join("\n")));
  else if (model === "TerminalFlow")
    replayTerminalFlow(JSON.parse(result.join("\n")));
  else if (model === "ReviewAnchor")
    await replayReviewAnchors(JSON.parse(result.join("\n")));
  else if (model === "AnswerOwnership") {
    assert.equal(result.shift(), "true", "承認の必須シナリオに到達できません");
    await replayAnswerOwnership(JSON.parse(result.join("\n")));
  } else if (model === "Recovery")
    assert.deepEqual(
      result,
      ["true"],
      model + " の必須シナリオに到達できません",
    );
  else if (model === "EditorSave") {
    const receipts = z
      .array(
        z.tuple([
          z.enum(["unknown", "base", "submitted", "external"]),
          z.string(),
        ]),
      )
      .parse(JSON.parse(result.join("\n")));
    assert.equal(new Set(receipts.map(([observation]) => observation)).size, 4);
    for (const [observation, receipt] of receipts)
      assert.equal(
        classifyFailedWrite(
          "base",
          "submitted",
          observation === "unknown" ? undefined : observation,
        ),
        receipt,
      );
  } else if (model === "Reload")
    await replayReloads(JSON.parse(result.join("\n")));
  else assert.equal(result.length, 0);
}

const phase = z.enum(["absent", ...phases]);
const flag = z.enum(["0", "1"]);
const snapshot = z.tuple([phase, phase, flag, flag]);
const recoveryCases = z.array(z.tuple([snapshot, snapshot]));

function replay(data: unknown) {
  const cases = recoveryCases.parse(data);
  // 1 セッションにつき未作成、4つの休止状態×アーカイブ有無、実行中、入力待ち。
  const sessionVariants = 1 + 4 * 2 + 2;
  assert.equal(cases.length, sessionVariants ** 2);
  assert.equal(
    new Set(cases.map(([before]) => JSON.stringify(before))).size,
    cases.length,
  );
  const scratch = mkdtempSync(join(tmpdir(), "grove-recovery-"));
  try {
    const path = join(scratch, "replay.sqlite");
    const expected = new Map<string, { state: string; archived: number }>();
    const proofs = new Set<string>();
    const before = new Store(path);
    try {
      before.atomic(() => {
        for (const [pairIndex, [source, target]] of cases.entries()) {
          for (const slot of [0, 1] as const) {
            const state = source[slot],
              recovered = target[slot];
            const archived = Number(source[slot + 2]);
            assert.equal(target[slot + 2], source[slot + 2]);
            if (state === "absent") {
              assert.equal(recovered, "absent");
              assert.equal(archived, 0);
              continue;
            }
            assert(recovered !== "absent");
            const id = `${pairIndex}-${slot}`;
            before.add({
              id,
              name: id,
              repo: "test",
              cwd: id,
              base: "HEAD",
              state,
              archived,
            });
            expected.set(id, { state: recovered, archived });
            proofs.add(
              `example : nextState ${phases.indexOf(state)} ${sessionEvents.indexOf("restart")} = ${phases.indexOf(recovered)} := by decide`,
            );
          }
        }
      });
    } finally {
      before.db.close();
    }
    const after = new Store(path);
    try {
      assert.equal(expected.size, 220);
      assert.equal(after.list().length, expected.size);
      for (const [id, record] of expected) {
        const row = after.get(id);
        assert.equal(row.state, record.state);
        assert.equal(row.archived, record.archived);
        assert.equal(row.cwd, id);
      }
    } finally {
      after.db.close();
    }
    assert.equal(proofs.size, phases.length);
    const agreement = join(scratch, "Recovery.lean");
    writeFileSync(
      agreement,
      [readFileSync("specs/Grove.lean", "utf8"), ...proofs].join("\n"),
    );
    execFileSync("lean", ["-DwarningAsError=true", agreement], {
      stdio: "inherit",
    });
    logger.info(
      `復旧${cases.length}組（SQLite ${expected.size}行）と Lean 4 の復旧遷移が一致`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

for (const model of Object.keys(models) as (keyof typeof models)[])
  await verify(model);
