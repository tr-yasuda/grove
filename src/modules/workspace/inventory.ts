import { settleTogether } from "../git/settle.ts";
import { z } from "zod";
import type { Store } from "../../store.ts";
import { diskUsageKiB } from "../../platform/diskUsage.ts";
import { gitText, git } from "../git/cli.ts";
import { revision } from "../git/validation.ts";
import { assertOwner } from "../git/worktrees.ts";

async function inspectWorktree(store: Store, id: string) {
  const { cwd, repo } = store.get(id);
  const activity = z
    .object({
      time: z
        .int()
        .refine((value) => Number.isFinite(new Date(value).getTime()))
        .nullable(),
    })
    .parse(
      store.db
        .prepare(
          `SELECT MAX(time) AS time FROM (
            SELECT time FROM (SELECT time FROM events WHERE sid=? ORDER BY seq DESC LIMIT 1)
            UNION ALL SELECT MAX(time) AS time FROM points WHERE sid=?
          )`,
        )
        .get(id, id),
    );
  // An old checkout without an owner record cannot be attributed reliably.
  const owner = () => assertOwner(cwd, repo, id.slice(0, 8), "require-record");
  await owner();
  const [usageKiB, status, branch, source, head] = await settleTogether([
    diskUsageKiB(cwd).catch(() => null),
    git(cwd, [
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--ignored",
      "--untracked-files=normal",
    ]),
    gitText(cwd, ["branch", "--show-current"]),
    gitText(repo, ["rev-parse", "--verify", "HEAD"]).then(revision),
    gitText(cwd, ["rev-parse", "--verify", "HEAD"]).then(revision),
  ]);
  const ahead = z.coerce
    .number()
    .int()
    .nonnegative()
    .parse(await gitText(cwd, ["rev-list", "--count", source + ".." + head]));
  let dirty = false;
  let untracked = false;
  let ignored = false;
  // Paths can contain newlines and non-UTF8 bytes. Read only status prefixes.
  for (let start = 0; start < status.length;) {
    const end = status.indexOf(0, start);
    if (end < start + 4) throw Error("Git の状態を確認できません。");
    const kind = status.toString("ascii", start, start + 2);
    if (kind === "!!") ignored = true;
    else if (kind === "??") untracked = true;
    else dirty = true;
    start = end + 1;
  }
  await owner();
  return {
    usageKiB,
    dirty,
    untracked,
    ignored,
    branch,
    ahead,
    lastActivity: activity.time,
  };
}

// Two independent walks keep the dialog responsive on a slow checkout.
// A refresh can reserve one further wave. Repeated requests for the same
// queued checkout share one future scan, never the stale in-flight result.
const SCAN_SLOTS = 2;
export function worktreeInventory(store: Store) {
  type Result = Awaited<ReturnType<typeof inspectWorktree>>;
  const running = new Set<string>();
  const queued = new Map<
    string,
    { promise: Promise<Result>; start: () => void }
  >();
  function dispatch() {
    for (const [id, request] of queued) {
      if (running.size >= SCAN_SLOTS) break;
      if (running.has(id)) continue;
      queued.delete(id);
      running.add(id);
      request.start();
    }
  }
  return (id: string) => {
    const pending = queued.get(id);
    if (pending) return pending.promise;
    if (queued.size >= SCAN_SLOTS)
      return Promise.reject<Result>(
        Error("計測中です。しばらく待ってから再計測してください。"),
      );
    let start!: () => void;
    const permit = new Promise<void>((resolve) => {
      start = resolve;
    });
    const promise = permit
      .then(() => inspectWorktree(store, id))
      .finally(() => {
        running.delete(id);
        dispatch();
      });
    queued.set(id, { promise, start });
    dispatch();
    return promise;
  };
}
