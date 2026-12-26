import { expiredReviews } from "../ui/shared/reviewStorage.ts";
import assert from "node:assert/strict";
import { z } from "zod";
import { canReanchor } from "../src/modules/review/reanchor.ts";
import {
  isSinceReview,
  reviewState,
  toggleViewed,
} from "../ui/features/review/progress.ts";
import { quint } from "./quintCli.ts";

const file = "specs/ReviewProgress.qnt";
quint("typecheck", file);
function cases(invariant: string, expression: string) {
  const [normal, faulty, ...rows] = quint(
    "repl",
    "-q",
    "--backend=typescript",
    "-r",
    file + "::ReviewProgress",
    invariant + "(false)",
    invariant + "(true)",
    expression,
  )
    .trim()
    .split(/\r?\n/);
  assert.equal(normal, "true");
  assert.equal(faulty, "false");
  return JSON.parse(rows.join("\n"));
}
const version = z.int().min(1).max(2);
const mark = z.int().min(0).max(2);
const progress = z
  .array(z.tuple([version, mark, mark, mark]))
  .length(6)
  .parse(cases("safe", "progressCases"));
assert.equal(new Set(progress.map((row) => row.slice(0, 2).join(","))).size, 6);
for (const [revision, saved, status, toggled] of progress) {
  const change = {
    path: "a",
    oldPath: "a",
    status: "M",
    version: String(revision),
  };
  const viewed = new Map<string, string>();
  if (saved) viewed.set(change.path, String(saved));
  assert.equal(
    reviewState(viewed, change),
    ["unseen", "viewed", "changed"][status],
  );
  assert.equal(
    toggleViewed(viewed, change).get(change.path),
    toggled ? String(toggled) : undefined,
  );
}

const flag = z.int().min(0).max(1);
const deliveries = ["draft", "sending", "uncertain", "sent"] as const;
const moves = z
  .array(z.tuple([z.int().min(0).max(3), version, version, flag, flag]))
  .length(32)
  .parse(cases("draftOnly", "moveCases"));
assert.equal(new Set(moves.map((row) => row.slice(0, 4).join(","))).size, 32);
for (const [state, original, target, blocked, allowed] of moves) {
  const note = {
    delivery: deliveries[state],
    sent: state === 3 ? 1 : 0,
    target: String(original),
  };
  assert.equal(canReanchor(note, "1", String(target), !!blocked), !!allowed);
}

const retention = z
  .array(z.tuple([z.int(), z.int(), version, flag, flag]))
  .length(18)
  .parse(cases("bounded", "retentionCases"));
assert.equal(
  new Set(retention.map((row) => row.slice(0, 3).join(","))).size,
  18,
);
for (const [old, newest, limit, keepOld, keepNew] of retention) {
  const expired = expiredReviews(
    [
      { key: "old", bytes: old, updated: 1 },
      { key: "new", bytes: newest, updated: 2 },
    ],
    limit,
    2,
  );
  assert.equal(!expired.includes("old"), !!keepOld);
  assert.equal(!expired.includes("new"), !!keepNew);
}

const refreshes = z
  .array(z.tuple([mark, mark, flag, mark]))
  .length(18)
  .parse(cases("refreshSafe", "refreshCases"));
assert.equal(
  new Set(refreshes.map((row) => row.slice(0, 3).join(","))).size,
  18,
);
for (const [base, point, pinned, expected] of refreshes) {
  const revisions = ["", "a", "b"];
  const keep = isSinceReview(revisions[base], revisions[point], !!pinned);
  assert.equal(keep ? base : 0, expected);
}
