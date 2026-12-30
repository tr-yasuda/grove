import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Store } from "../../store.ts";
import { git } from "../git/cli.ts";
import {
  changedFileStage,
  fileStageBlob,
  fileStageError,
  fileStagePatch,
  inspectFileStage,
  sameFileVersion,
  type FileStageAction,
  type FileVersion,
} from "../git/fileStage.ts";
import { fileStagePaths } from "../git/fileStagePaths.ts";
import {
  confirmIndexDurability,
  installedIndexIdentity,
  InstalledIndexDurabilityError,
  withIndexLock,
  type IndexLock,
} from "../git/partialIndex.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { settleTogether } from "../git/settle.ts";
import { EditorFileTooLargeError, revision } from "../git/validation.ts";
import { assertOwner } from "../git/worktrees.ts";

const objectId = z.string().transform(revision);
const fileVersion = z
  .object({ mode: z.enum(["100644", "100755"]), oid: objectId })
  .nullable();
const undoRecord = z.object({
  key: z.uuid(),
  action: z.enum(["stage", "unstage"]),
  path: z.string(),
  head: objectId,
  diskIdentity: z.string().nullable(),
  diskOid: objectId.nullable(),
  installedIndex: z.string(),
  before: fileVersion,
  after: fileVersion,
});
type UndoRecord = z.infer<typeof undoRecord>;
type NewUndoRecord = Omit<UndoRecord, "installedIndex">;

const journal = z.object({
  generation: z.uuid(),
  undo: undoRecord.nullable(),
  pending: z
    .object({
      beforeIndex: z.string(),
      afterIndex: z.string(),
      next: undoRecord.nullable(),
    })
    .optional(),
});
type Journal = z.infer<typeof journal>;

function visibleUndo(record: UndoRecord | null) {
  if (record)
    return { key: record.key, path: record.path, action: record.action };
}

export function fileStageApi(store: Store, busy: (id: string) => boolean) {
  const confirmationSession = randomUUID();
  function available(id: string) {
    if (busy(id) || store.get(id).archived)
      throw fileStageError(
        "busy",
        "実行中またはアーカイブ済みのセッションは操作できません。",
      );
  }

  function locked<T>(
    id: string,
    operation: (cwd: string, verifyOwner: () => Promise<void>) => Promise<T>,
  ) {
    const { cwd, repo } = store.get(id);
    async function verifyOwner() {
      await assertOwner(cwd, repo, id.slice(0, 8));
      available(id);
    }
    return withWorktreeLock(cwd, async () => {
      await verifyOwner();
      try {
        return await operation(cwd, verifyOwner);
      } catch (error) {
        if (error instanceof EditorFileTooLargeError)
          throw fileStageError("too-large", error.message, error);
        if (error instanceof InstalledIndexDurabilityError)
          throw fileStageError("unknown-outcome", error.message, error);
        throw error;
      }
    });
  }

  function recoveryRow(id: string) {
    const row = store.db
      .prepare("SELECT body FROM file_stage_recovery WHERE sid=?")
      .get(id);
    return row && z.string().parse(row.body);
  }

  async function getUndo(id: string, cwd: string) {
    const stored = recoveryRow(id);
    if (!stored) return { stored, undo: null };
    const { undo, pending } = journal.parse(JSON.parse(stored));
    if (!pending) return { stored, undo };
    const index = await installedIndexIdentity(cwd);
    if (index === pending.beforeIndex) return { stored, undo };
    if (index === pending.afterIndex) {
      await confirmIndexDurability(cwd);
      const settled = replaceRecovery(id, stored, { undo: pending.next });
      return { stored: settled, undo: pending.next };
    }
    return {
      stored,
      undo: pending.next && pending.next.path !== undo?.path ? undo : null,
      uncertain: pending.next ?? undo,
    };
  }

  function replaceRecovery(
    id: string,
    expected: string | undefined,
    next: Omit<Journal, "generation">,
  ) {
    const body = JSON.stringify({ generation: randomUUID(), ...next });
    const query =
      expected === undefined
        ? store.db
            .prepare(
              "INSERT OR IGNORE INTO file_stage_recovery(sid, body) VALUES (?,?)",
            )
            .run(id, body)
        : store.db
            .prepare(
              "UPDATE file_stage_recovery SET body=? WHERE sid=? AND body=?",
            )
            .run(body, id, expected);
    if (query.changes !== 1) throw changedFileStage();
    return body;
  }

  async function comparison(
    id: string,
    cwd: string,
    path: string,
    action: FileStageAction,
  ) {
    const indexIdentity = await installedIndexIdentity(cwd);
    const { state, contents } = await inspectFileStage(
      cwd,
      path,
      action === "stage",
    );
    const before = state.index;
    const after = action === "stage" ? state.work : state.headEntry;
    if (sameFileVersion(before, after)) throw changedFileStage();
    const recovery = await getUndo(id, cwd);
    if ((await installedIndexIdentity(cwd)) !== indexIdentity)
      throw changedFileStage();
    const token = confirmationToken(
      id,
      cwd,
      path,
      action,
      state,
      indexIdentity,
      recovery.stored,
      recovery.uncertain?.key,
    );
    return { token, before, after, state, contents, recovery };
  }

  function confirmationToken(...confirmed: unknown[]) {
    return createHash("sha256")
      .update(JSON.stringify([confirmationSession, ...confirmed]))
      .digest("hex");
  }

  async function undoComparison(id: string, cwd: string, key: string) {
    const indexIdentity = await installedIndexIdentity(cwd);
    const recovery = await getUndo(id, cwd);
    const record = recovery.undo;
    if (!record || record.key !== key) throw changedFileStage();
    const { path, head, diskIdentity, diskOid, after } = record;
    const { state } = await inspectFileStage(cwd, path);
    if (
      state.head !== head ||
      state.diskIdentity !== diskIdentity ||
      (state.work?.oid ?? null) !== diskOid ||
      !sameFileVersion(state.index, after) ||
      (await installedIndexIdentity(cwd)) !== indexIdentity
    )
      throw changedFileStage();
    return {
      recovery,
      record,
      indexChanged: indexIdentity !== record.installedIndex,
      token: confirmationToken(
        id,
        cwd,
        "undo",
        key,
        state,
        indexIdentity,
        recovery.stored,
      ),
    };
  }

  function indexLocked<T>(
    id: string,
    cwd: string,
    operation: (lock: IndexLock) => Promise<T>,
  ) {
    return withIndexLock(cwd, operation, () => available(id)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST")
          throw fileStageError(
            "locked",
            "Git インデックスを他の操作が使用しています。操作が終わってから差分を確認し直してください。",
            error,
          );
        throw error;
      },
    );
  }

  async function install(
    cwd: string,
    lock: IndexLock,
    id: string,
    path: string,
    next: FileVersion,
    recovery: Awaited<ReturnType<typeof getUndo>>,
    undo: NewUndoRecord | null,
    verify: () => Promise<void>,
  ) {
    const beforeIndex = await installedIndexIdentity(cwd);
    let prepared: { body: string; undo: UndoRecord | null } | undefined;
    async function recordIntent(afterIndex: string) {
      await verify();
      available(id);
      const nextUndo = undo && { ...undo, installedIndex: afterIndex };
      const body = replaceRecovery(id, recovery.stored, {
        undo: recovery.undo,
        pending: { beforeIndex, afterIndex, next: nextUndo },
      });
      prepared = { body, undo: nextUndo };
    }
    if (next) await lock.stage(next.mode, next.oid, path, recordIntent);
    else await lock.remove(path, recordIntent);
    if (!prepared) throw changedFileStage();
    try {
      replaceRecovery(id, prepared.body, { undo: prepared.undo });
    } catch (error) {
      throw fileStageError(
        "unknown-outcome",
        "インデックスを更新しましたが、操作記録を確定できませんでした。ステージを確認してください。",
        error,
      );
    }
  }

  return {
    fileStagePaths: (id: string) => locked(id, fileStagePaths),
    fileStagePreview: (id: string, path: string, action: FileStageAction) =>
      locked(id, async (cwd) => {
        const { token, before, after, state, contents, recovery } =
          await comparison(id, cwd, path, action);
        const [previous, head] = await settleTogether([
          fileStageBlob(cwd, before),
          fileStageBlob(cwd, state.headEntry),
        ]);
        const diff = await fileStagePatch(
          path,
          previous,
          action === "stage" ? contents : head,
        );
        return {
          token,
          path,
          action,
          before,
          after,
          diff,
          replacesStaged: !sameFileVersion(before, state.headEntry),
          afterMatchesHead: sameFileVersion(after, state.headEntry),
          previousUndo: visibleUndo(recovery.undo),
          uncertainUndo: recovery.uncertain && {
            key: recovery.uncertain.key,
            path: recovery.uncertain.path,
            action: recovery.uncertain.action,
            before: recovery.uncertain.before,
          },
        };
      }),
    fileStageApply: (
      id: string,
      path: string,
      action: FileStageAction,
      token: string,
    ) =>
      locked(id, (cwd, verifyOwner) =>
        indexLocked(id, cwd, async (lock) => {
          const confirmed = await comparison(id, cwd, path, action);
          if (confirmed.token !== token) throw changedFileStage();
          const { before, after, state, contents, recovery } = confirmed;
          await settleTogether([
            fileStageBlob(cwd, before),
            fileStageBlob(cwd, state.headEntry),
          ]);
          if (
            action === "stage" &&
            after &&
            (contents === undefined ||
              (await lock.writeBlob(contents)) !== after.oid)
          )
            throw changedFileStage();
          if (before) {
            await git(cwd, [
              "-c",
              "core.fsync=reference",
              "-c",
              "core.fsyncMethod=fsync",
              "-c",
              "core.hooksPath=/dev/null",
              "update-ref",
              "refs/ade/file-stage/" + before.oid,
              before.oid,
            ]);
          }
          const undo: NewUndoRecord = {
            key: randomUUID(),
            path,
            action,
            before,
            after,
            head: state.head,
            diskIdentity: state.diskIdentity,
            diskOid: state.work?.oid ?? null,
          };
          await install(
            cwd,
            lock,
            id,
            path,
            after,
            recovery,
            undo,
            async () => {
              await verifyOwner();
              if ((await comparison(id, cwd, path, action)).token !== token)
                throw changedFileStage();
            },
          );
        }),
      ),
    fileStageLast: (id: string) =>
      locked(id, async (cwd) => {
        const { undo, uncertain } = await getUndo(id, cwd);
        if (!undo && uncertain)
          throw fileStageError(
            "unknown-outcome",
            "中断した操作の成否を確認できません。ターミナルでステージを確認してください。",
          );
        return visibleUndo(undo);
      }),
    fileStageUndoPreview: (id: string, key: string) =>
      locked(id, async (cwd) => {
        const { record, token, indexChanged } = await undoComparison(
          id,
          cwd,
          key,
        );
        const { path, action, after: before, before: after } = record;
        const [previous, restored] = await settleTogether([
          fileStageBlob(cwd, before),
          fileStageBlob(cwd, after),
        ]);
        const diff = await fileStagePatch(path, previous, restored);
        return { token, path, action, before, after, diff, indexChanged };
      }),
    fileStageUndo: (id: string, key: string, token: string) =>
      locked(id, (cwd, verifyOwner) =>
        indexLocked(id, cwd, async (lock) => {
          const confirmed = await undoComparison(id, cwd, key);
          if (token !== confirmed.token) throw changedFileStage();
          const {
            record: { path, before },
            recovery,
          } = confirmed;
          await fileStageBlob(cwd, before);
          await install(
            cwd,
            lock,
            id,
            path,
            before,
            recovery,
            null,
            async () => {
              await verifyOwner();
              if (
                (await undoComparison(id, cwd, key)).token !== confirmed.token
              )
                throw changedFileStage();
            },
          );
        }),
      ),
  };
}
