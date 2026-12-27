import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store, Session } from "../../store.ts";
import { assertOwner } from "../git/worktrees.ts";
import { revision } from "../git/validation.ts";
import {
  expireSourceScreenshots,
  MAX_RECENT_COMPARISON_PAIRS,
  readComparisonScreenshots,
  removeComparisonScreenshots,
  screenshotStatus,
} from "../../persistence/comparisonScreenshots.ts";
import {
  comparisonPngPath,
  type ScreenshotRequest,
} from "./comparisonScreenshot.ts";
import { findWorktreeJob } from "./jobs.ts";

// Bound output transferred per dialog. Full logs remain in the two sessions.
const OUTPUT_CHARS = 4096;
const rowSchema = z.object({
  child: z.uuid(),
  batch: z.uuid(),
  side: z.int().min(0).max(1),
  target: z.string().transform(revision),
  command: z.string(),
  created: z.int(),
  state: z.enum(["running", "completed", "failed", "interrupted"]),
  ceiling: z.int().nonnegative().nullable(),
  screenshotPath: z.string().nullable(),
  screenshotStatus: screenshotStatus.nullable(),
});
type ComparisonRow = z.infer<typeof rowSchema>;
type Actions = {
  fork: (source: string, tree: string, name: string) => Promise<Session>;
  run: (
    id: string,
    key: string,
    tree: string,
    moduleVersion?: string,
    screenshot?: ScreenshotRequest,
  ) => void;
  blocked: (id: string) => boolean;
  notify: (id: string) => void;
};

export function comparisonAllowed(
  before: string,
  after: string,
  available: boolean,
  left: boolean,
  right: boolean,
) {
  return before !== after && available && left && right;
}
function readResult(store: Store, row: ComparisonRow) {
  const session = store.get(row.child);
  const events =
    row.ceiling === null
      ? []
      : store.db
          .prepare(
            "SELECT kind,substr(text,-?) AS text FROM events WHERE sid=? AND seq<=? AND kind IN ('output','error','taskModuleChanged','taskModuleTreeChanged') ORDER BY seq DESC LIMIT 4",
          )
          .all(OUTPUT_CHARS, row.child, row.ceiling)
          .map((entry) =>
            z.object({ kind: z.string(), text: z.string() }).parse(entry),
          )
          .reverse();
  const result =
    row.ceiling === null ? undefined : store.jobResult(row.child, row.ceiling);
  const valid =
    result &&
    result.revision === row.target &&
    result.command === row.command &&
    result.state === row.state;
  return {
    ...row,
    name: session.name,
    result: valid ? result : undefined,
    taskFailure: events.findLast(
      ({ kind }) =>
        kind === "taskModuleChanged" || kind === "taskModuleTreeChanged",
    )?.kind,
    output: events
      .map((event) => event.text)
      .join("\n")
      .slice(-OUTPUT_CHARS)
      .replace(/^[\uDC00-\uDFFF]/, ""),
  };
}
export function comparisonApi(store: Store, actions: Actions) {
  const preparing = new Set<string>();
  function available(id: string) {
    return !actions.blocked(id) && !store.get(id).archived;
  }
  async function definition(session: Session, key: string) {
    await assertOwner(session.cwd, session.repo, session.id.slice(0, 8));
    return findWorktreeJob(session.cwd, key);
  }
  return {
    jobComparisons: (source: string) => {
      const rows = store.db
        .prepare(
          `SELECT comparison.*,capture.path AS screenshotPath,capture.status AS screenshotStatus
           FROM job_comparisons AS comparison LEFT JOIN job_comparison_screenshots AS capture ON capture.child=comparison.child
           WHERE comparison.source=? ORDER BY comparison.created DESC,comparison.batch,comparison.side LIMIT ?`,
        )
        .all(source, MAX_RECENT_COMPARISON_PAIRS * 2)
        .map((row) => rowSchema.parse(row));
      return rows.map((row) => readResult(store, row));
    },
    jobComparisonScreenshots: (source: string, batch: string) =>
      readComparisonScreenshots(store.db, source, batch),
    removeJobComparisonScreenshots: (source: string, batch: string) =>
      removeComparisonScreenshots(store.db, source, batch),
    compareJobs: async (
      source: string,
      before: string,
      after: string,
      key: string,
      pngPath?: string,
    ) => {
      const path =
        pngPath === undefined ? undefined : comparisonPngPath.parse(pngPath);
      if (
        preparing.has(source) ||
        !available(source) ||
        store.db
          .prepare(
            "SELECT 1 FROM job_comparisons WHERE source=? AND state='running'",
          )
          .get(source)
      )
        throw Error("比較または別の作業が進行中です。");
      const original = store.get(source);
      const revisions = new Set(store.points(source).map((point) => point.rev));
      if (before === after || !revisions.has(before) || !revisions.has(after))
        throw Error("異なる2つの記録済みの版を選んでください。");
      preparing.add(source);
      try {
        const task = await definition(original, key);
        if (!task) throw Error("タスクの定義を再確認してください。");
        const left = await actions.fork(
          source,
          before,
          original.name + " · A · " + before.slice(0, 8),
        );
        const right = await actions.fork(
          source,
          after,
          original.name + " · B · " + after.slice(0, 8),
        );
        const leftJob = await definition(left, key);
        const rightJob = await definition(right, key);
        const sides = [left, right];
        const ready =
          available(source) &&
          sides.every(
            (session) =>
              available(session.id) && store.get(session.id).state === "ready",
          );
        if (
          !leftJob ||
          !rightJob ||
          !comparisonAllowed(before, after, ready, true, true)
        )
          throw Error(
            "両方の作業先で同じタスクを実行できません。作成済みのセッションを確認してください。",
          );
        const batch = randomUUID(),
          created = Date.now();
        const trees = [before, after];
        store.atomic(() => {
          const save = store.db.prepare(
            "INSERT INTO job_comparisons(child,source,batch,side,target,command,created) VALUES(?,?,?,?,?,?,?)",
          );
          const requestScreenshot = store.db.prepare(
            "INSERT INTO job_comparison_screenshots(child,path) VALUES(?,?)",
          );
          sides.forEach((session, index) => {
            save.run(
              session.id,
              source,
              batch,
              index,
              trees[index],
              task.command,
              created,
            );
            if (path) requestScreenshot.run(session.id, path);
          });
          expireSourceScreenshots(store.db, source);
        });
        const approvedJobs = [leftJob, rightJob];
        for (const [index, session] of sides.entries()) {
          try {
            actions.run(
              session.id,
              key,
              trees[index],
              approvedJobs[index].moduleVersion,
              path ? { batch, path } : undefined,
            );
          } catch (error) {
            store.db
              .prepare(
                "UPDATE job_comparisons SET state='failed',ceiling=0 WHERE batch=? AND side>=? AND state='running'",
              )
              .run(batch, index);
            throw error;
          }
        }
        return batch;
      } finally {
        preparing.delete(source);
        actions.notify(source);
      }
    },
  };
}
