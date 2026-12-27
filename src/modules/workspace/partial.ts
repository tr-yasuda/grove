import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { Store } from "../../store.ts";
import { git, gitText } from "../git/cli.ts";
import {
  checked,
  confirmRenameDurability,
  fileIdentity,
  read,
  saveUnderLock,
} from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  assertEditorSize,
  revision,
  text,
  validatePath,
} from "../git/validation.ts";
import {
  applyHunk,
  diffHunks,
  partialPaths,
  type PartialAction,
} from "../git/partialDiff.ts";
import { withIndexLock } from "../git/partialIndex.ts";

const hash = z.string().transform(revision);
const recoverySchema = z.object({
  key: z.uuid(),
  action: z.enum(["stage", "discard"]),
  path: z.string(),
  head: hash,
  mode: z.enum(["100644", "100755"]),
  index: hash,
  work: hash,
  replacement: hash,
  undoBefore: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
type Recovery = z.infer<typeof recoverySchema>;

function stale() {
  return Error(
    "対象のファイルかステージが変わりました。差分を再取得してください。",
  );
}

async function blob(cwd: string, id: string) {
  assertEditorSize(
    Number(await gitText(cwd, ["cat-file", "-s", revision(id)])),
  );
  return text(await git(cwd, ["cat-file", "blob", id]));
}

async function inspect(
  cwd: string,
  path: string,
  work: string,
  restoredWork?: string,
) {
  validatePath(path);
  const entry = await gitText(cwd, [
    "ls-files",
    "-v",
    "--stage",
    "-z",
    "--",
    path,
  ]);
  const match = /^H (100644|100755) ([0-9a-f]+) 0\t/.exec(entry);
  if (!match || entry.slice(match[0].length) !== path + "\0")
    throw Error("追跡中の通常ファイルだけを部分操作できます。");
  const mode = z.enum(["100644", "100755"]).parse(match[1]);
  const index = revision(match[2]);
  const { stat } = await checked(cwd, path);
  if ((stat.mode & 0o111 ? "100755" : "100644") !== mode)
    throw Error("実行権の変更を先に確認してください。");
  const working = await read(cwd, path);
  if (working !== (await blob(cwd, work))) {
    if (!restoredWork || working !== (await blob(cwd, restoredWork)))
      throw stale();
    work = restoredWork;
  }
  const head = revision(await gitText(cwd, ["rev-parse", "--verify", "HEAD"]));
  return { state: { path, head, mode, index, work }, working, stat };
}

async function comparison(cwd: string, path: string, target: string) {
  const entry = await gitText(cwd, [
    "ls-tree",
    "-z",
    revision(target),
    "--",
    path,
  ]);
  const match = /^(100644|100755) blob ([0-9a-f]+)\t/.exec(entry);
  if (!match || entry.slice(match[0].length) !== path + "\0")
    throw Error("作業ツリーにある通常ファイルを選んでください。");
  const { state, working } = await inspect(cwd, path, revision(match[2]));
  if (match[1] !== state.mode) throw stale();
  const staged = await blob(cwd, state.index);
  const hunks = await diffHunks(cwd, state.index, state.work);
  const token = createHash("sha256")
    .update(JSON.stringify([state, target, hunks]))
    .digest("hex");
  return { state, working, staged, hunks, token };
}

export function undoDisposition(
  recovery: Pick<
    Recovery,
    "action" | "index" | "work" | "replacement" | "mode" | "head" | "undoBefore"
  >,
  current: Pick<Recovery, "index" | "work" | "mode" | "head">,
  identity: string,
) {
  if (current.head !== recovery.head || current.mode !== recovery.mode)
    return "changed";
  if (
    current.index ===
      (recovery.action === "stage" ? recovery.replacement : recovery.index) &&
    current.work ===
      (recovery.action === "discard" ? recovery.replacement : recovery.work) &&
    (recovery.undoBefore === undefined || recovery.undoBefore === identity)
  )
    return "restore";
  if (
    recovery.undoBefore !== undefined &&
    current.index === recovery.index &&
    current.work === recovery.work
  )
    return "cleanup";
  return "changed";
}

export function partialApi(store: Store, busy: (id: string) => boolean) {
  function latest(id: string) {
    const row = store.db
      .prepare("SELECT body FROM partial_recovery WHERE sid=?")
      .get(id);
    if (!row) return;
    return recoverySchema.parse(JSON.parse(z.string().parse(row.body)));
  }
  function ensureAvailable(id: string) {
    if (busy(id) || store.get(id).archived)
      throw Error("実行中またはアーカイブ済みのセッションは操作できません。");
  }
  async function locked<T>(
    id: string,
    operation: (cwd: string, ready: () => Promise<void>) => Promise<T>,
  ) {
    const { cwd, repo } = store.get(id);
    async function ready() {
      await assertOwner(cwd, repo, id.slice(0, 8));
      ensureAvailable(id);
    }
    return withWorktreeLock(cwd, async () => {
      await ready();
      return operation(cwd, ready);
    });
  }
  return {
    partialPaths: (id: string, target: string) =>
      locked(id, (cwd) => partialPaths(cwd, target)),
    partialPreview: (id: string, path: string, target: string) =>
      locked(id, async (cwd) => {
        const { hunks, token } = await comparison(cwd, path, target);
        return { hunks, token };
      }),
    partialLast: (id: string) => {
      const recovery = latest(id);
      if (recovery)
        return {
          key: recovery.key,
          action: recovery.action,
          path: recovery.path,
        };
    },
    partialApply: (
      id: string,
      path: string,
      target: string,
      token: string,
      position: number,
      action: PartialAction,
    ) =>
      locked(id, async (cwd, ready) =>
        withIndexLock(cwd, async (lock) => {
          const {
            state,
            working,
            staged,
            hunks,
            token: current,
          } = await comparison(cwd, path, target);
          const selected = hunks[position];
          if (!selected || current !== token) throw stale();
          const updated = applyHunk(action, selected, staged, working);
          assertEditorSize(Buffer.byteLength(updated));
          const replacement = await lock.writeBlob(updated);
          const previous = action === "stage" ? state.index : state.work;
          if (replacement === previous) throw stale();
          // Undo reads both the original and, on discard, the new worktree
          // blob. A file on disk alone is not a GC root. Pin both before
          // replacing the prior undo record or modifying the checkout.
          const retained =
            action === "discard" ? [previous, replacement] : [previous];
          for (const oid of retained)
            await git(cwd, ["update-ref", "refs/ade/partial/" + oid, oid]);
          const record: Recovery = {
            ...state,
            key: randomUUID(),
            action,
            replacement,
          };
          const prior = latest(id);
          async function verify() {
            await ready();
            const { state: now } = await inspect(cwd, path, state.work);
            if (
              now.head !== state.head ||
              now.index !== state.index ||
              now.mode !== state.mode
            )
              throw stale();
          }
          function recordIntent() {
            ensureAvailable(id);
            store.db
              .prepare(
                "INSERT INTO partial_recovery(sid, body) VALUES (?,?) ON CONFLICT(sid) DO UPDATE SET body=excluded.body",
              )
              .run(id, JSON.stringify(record));
          }
          try {
            if (action === "stage")
              await lock.stage(state.mode, replacement, path, async () => {
                await verify();
                recordIntent();
              });
            else {
              await verify();
              await saveUnderLock(cwd, path, working, updated, {
                beforeRename: recordIntent,
              });
            }
          } catch (error) {
            // Rename can fail after persisting intent, or fsync after rename. Only
            // reinstate the prior undo when the original content is still present.
            if (latest(id)?.key === record.key) {
              const unchanged = await inspect(cwd, path, state.work).catch(
                () => undefined,
              );
              if (unchanged?.state.index === state.index) {
                if (prior)
                  store.db
                    .prepare("UPDATE partial_recovery SET body=? WHERE sid=?")
                    .run(JSON.stringify(prior), id);
                else
                  store.db
                    .prepare("DELETE FROM partial_recovery WHERE sid=?")
                    .run(id);
              }
            }
            throw error;
          }
        }),
      ),
    partialUndo: (id: string, key: string) =>
      locked(id, async (cwd, ready) =>
        withIndexLock(
          cwd,
          async (lock) => {
            const saved = latest(id);
            if (!saved || saved.key !== key) throw stale();
            const { action, path, mode, index, work, replacement, undoBefore } =
              saved;
            const expectedWork = action === "stage" ? work : replacement;
            const { state, working, stat } = await inspect(
              cwd,
              path,
              expectedWork,
              undoBefore !== undefined && action === "discard"
                ? work
                : undefined,
            );
            const identityOf = (workingStat: typeof stat) =>
              action === "stage"
                ? lock.indexIdentity()
                : fileIdentity(workingStat);
            const identity = await identityOf(stat);
            const disposition = undoDisposition(saved, state, identity);
            if (disposition === "changed") throw stale();
            const verify = async () => {
              await ready();
              const { state, stat } = await inspect(cwd, path, expectedWork);
              const currentIdentity = await identityOf(stat);
              if (
                undoDisposition(saved, state, currentIdentity) !== "restore" ||
                latest(id)?.key !== key
              )
                throw stale();
              return currentIdentity;
            };
            function recordIntent(identity: string) {
              ensureAvailable(id);
              if (undoBefore !== undefined) return;
              // 同じ内容が外部から復元後に書き戻されても、古い復元記録で上書きしない。
              const update = store.db
                .prepare(
                  "UPDATE partial_recovery SET body=? WHERE sid=? AND json_extract(body, '$.key')=?",
                )
                .run(
                  JSON.stringify({ ...saved, undoBefore: identity }),
                  id,
                  key,
                );
              if (update.changes !== 1) throw stale();
            }
            if (disposition === "restore") {
              if (action === "stage")
                await lock.stage(mode, index, path, async () => {
                  recordIntent(await verify());
                });
              else
                await saveUnderLock(cwd, path, working, await blob(cwd, work), {
                  expectedStat: stat,
                  verify: async () => {
                    await verify();
                  },
                  beforeRename: () => recordIntent(identity),
                });
            } else {
              await ready();
              if (action === "stage") await lock.confirmDurability();
              else await confirmRenameDurability(join(cwd, path));
            }
            try {
              store.db
                .prepare(
                  "DELETE FROM partial_recovery WHERE sid=? AND json_extract(body, '$.key')=?",
                )
                .run(id, key);
            } catch (cause) {
              throw Error(
                "変更を元に戻しましたが、復旧記録を削除できませんでした。「部分操作」を開き直し、「元に戻す」を再試行してください。",
                { cause },
              );
            }
          },
          () => ensureAvailable(id),
        ),
      ),
  };
}
