import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import type { Store } from "../../store.ts";
import { logger } from "../../platform/logger.ts";
import { fileTextVersion } from "../editor/location.ts";
import {
  fileBirthIdentity,
  fileIdentity,
  renamedFileIdentity,
  saveUnderLock,
} from "../git/files.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import {
  assertSearchScope,
  prepareReplacement,
  readReplacementFile,
  staleReplacement,
  type PlannedReplacement,
  type TextReplacementRequest,
} from "./replacementPlan.ts";
import {
  beginReplacement,
  markReplacementFile,
  recordInterruption,
  recordStaging,
  replacementHistory,
  type RecordedReplacement,
  type ReplacementAction,
} from "./replacementJournal.ts";
import {
  clearReplacementStaging,
  createReplacementStaging,
  stagedFilename,
} from "./replacementStaging.ts";

export type ReplacementFileResult = {
  path: string;
  state: "applied" | "unchanged" | "restored" | "changed" | "unavailable";
  restoreKey?: string;
  backupKey?: string;
  durabilityUnconfirmed?: true;
};

type BatchResult = {
  key: string;
  files: ReplacementFileResult[];
  stopped?: string;
};
export type ReplacementResult = BatchResult & { previous?: BatchResult };

export class ProjectReplace {
  private preview?: { id: string; key: string; files: PlannedReplacement[] };
  private previewRequest = 0;
  private readonly store: Store;
  private readonly busy: (id: string) => boolean;

  constructor(store: Store, busy: (id: string) => boolean) {
    this.store = store;
    this.busy = busy;
  }

  resetPreview() {
    this.previewRequest++;
    this.preview = undefined;
  }

  private available(id: string) {
    if (this.busy(id) || this.store.get(id).archived)
      throw Error("実行中またはアーカイブ済みのセッションは置換できません。");
  }

  private locked<T>(
    id: string,
    task: (cwd: string, checkOwner: () => Promise<void>) => Promise<T>,
  ) {
    const { cwd, repo } = this.store.get(id);
    const checkOwner = () => assertOwner(cwd, repo, id.slice(0, 8));
    return withWorktreeLock(cwd, async () => {
      await checkOwner();
      return task(cwd, checkOwner);
    });
  }

  private readJournal<T>(
    id: string,
    task: (cwd: string | undefined) => Promise<T>,
  ) {
    const { cwd, repo } = this.store.get(id);
    return withWorktreeLock(cwd, async () => {
      const owned = await assertOwner(cwd, repo, id.slice(0, 8)).then(
        () => true,
        () => false,
      );
      return task(owned ? cwd : undefined);
    });
  }

  private async batchStatus(
    cwd: string | undefined,
    batch: RecordedReplacement,
  ): Promise<BatchResult> {
    const files: ReplacementFileResult[] = [];
    for (const file of batch.files) {
      const { path, before, after, original, applied, restored } = file;
      const current = cwd
        ? await readReplacementFile(cwd, path).catch(() => undefined)
        : undefined;
      if (!current) {
        files.push({ path, state: "unavailable", backupKey: file.restore_key });
        continue;
      }
      const prepared = renamedFileIdentity(current.stat);
      const version = fileIdentity(current.stat);
      if (
        prepared === restored &&
        current.content === before &&
        (file.restored_version === null || version === file.restored_version)
      ) {
        files.push({
          path,
          state: "restored",
          durabilityUnconfirmed: file.restored_synced ? undefined : true,
        });
      } else if (
        prepared === applied &&
        fileTextVersion(current.content) === after &&
        (file.applied_version === null || version === file.applied_version)
      ) {
        files.push({
          path,
          state: "applied",
          restoreKey: file.applied_version ? file.restore_key : undefined,
          backupKey: file.applied_synced ? undefined : file.restore_key,
          durabilityUnconfirmed: file.applied_synced ? undefined : true,
        });
      } else if (version === original && current.content === before) {
        files.push({ path, state: "unchanged" });
      } else
        files.push({ path, state: "changed", backupKey: file.restore_key });
    }
    const interrupted = files.find(({ path }) => path === batch.stopped);
    const stopped =
      interrupted?.state === "restored" && !interrupted.durabilityUnconfirmed
        ? undefined
        : (batch.stopped ?? undefined);
    return { key: batch.key, files, stopped };
  }

  private async clearStaging(cwd: string, batch: RecordedReplacement) {
    try {
      await clearReplacementStaging(cwd, batch);
    } catch {
      logger.warn("本文置換の一時ディレクトリーを片付けられませんでした。");
    }
  }

  private async status(
    cwd: string | undefined,
    id: string,
  ): Promise<ReplacementResult | undefined> {
    const [latest, previous] = replacementHistory(this.store, id);
    if (!latest) return;
    if (cwd) await this.clearStaging(cwd, latest);
    const current = await this.batchStatus(cwd, latest);
    if (!previous) return current;
    if (cwd) await this.clearStaging(cwd, previous);
    const earlier = await this.batchStatus(cwd, previous);
    return earlier.files.some(
      ({ restoreKey, backupKey, state }) =>
        restoreKey || backupKey || state === "restored",
    )
      ? { ...current, previous: earlier }
      : current;
  }

  private async save(
    cwd: string,
    id: string,
    batch: RecordedReplacement,
    staging: Awaited<ReturnType<typeof createReplacementStaging>>,
    checkOwner: () => Promise<void>,
    file: {
      path: string;
      expected: string;
      value: string;
      stat: Stats;
      restoreKey: string;
    },
    action: ReplacementAction,
  ) {
    const { path, expected, value, stat, restoreKey } = file;
    const { key } = batch;
    await saveUnderLock(cwd, path, expected, value, {
      expectedStat: stat,
      staging: { ...staging, name: stagedFilename(restoreKey, action) },
      created: (created) =>
        markReplacementFile(this.store, key, path, action, {
          created: fileBirthIdentity(created),
        }),
      prepared: (staged) =>
        markReplacementFile(this.store, key, path, action, {
          prepared: renamedFileIdentity(staged),
        }),
      renamed: (renamed) =>
        markReplacementFile(this.store, key, path, action, {
          version: fileIdentity(renamed),
        }),
      verify: checkOwner,
      beforeRename: () => this.available(id),
    });
    markReplacementFile(this.store, key, path, action, { synced: true });
  }

  private async result(cwd: string, id: string, key: string, stopped?: string) {
    if (stopped) recordInterruption(this.store, key, stopped);
    const result = await this.status(cwd, id);
    if (!result) throw Error("置換の復元記録が見つかりません。");
    return result;
  }

  readonly api = {
    previewTextReplacement: (id: string, input: TextReplacementRequest) => {
      this.resetPreview();
      const request = this.previewRequest;
      return this.locked(id, async (cwd) => {
        this.available(id);
        const files = await prepareReplacement(cwd, input);
        if (request !== this.previewRequest) throw staleReplacement();
        const key = randomUUID();
        this.preview = { id, key, files };
        return {
          key,
          files: files.map(({ path, changes }) => ({ path, changes })),
        };
      });
    },

    applyTextReplacement: (id: string, key: string) =>
      this.locked(id, async (cwd, checkOwner) => {
        this.available(id);
        const plan = this.preview;
        if (plan?.id !== id || plan.key !== key) throw staleReplacement();
        this.resetPreview();
        await assertSearchScope(
          cwd,
          plan.files.map(({ path }) => path),
        );
        const originals: Stats[] = [];
        for (const { path, original, before } of plan.files) {
          const current = await readReplacementFile(cwd, path);
          if (
            fileIdentity(current.stat) !== original ||
            current.content !== before
          )
            throw staleReplacement(path);
          originals.push(current.stat);
        }
        const previous = await this.status(cwd, id);
        const recoverable = [previous, previous?.previous].find((batch) =>
          batch?.files.some(
            ({ restoreKey, backupKey }) => !!(restoreKey || backupKey),
          ),
        );
        this.available(id);
        beginReplacement(this.store, id, key, plan.files, recoverable?.key);
        const batch = replacementHistory(this.store, id)[0];
        const staging = await createReplacementStaging(cwd);
        recordStaging(this.store, key, staging);
        let stopped: string | undefined;
        for (const [index, { path, before, after }] of plan.files.entries()) {
          try {
            await this.save(
              cwd,
              id,
              batch,
              staging,
              checkOwner,
              {
                path,
                expected: before,
                value: after,
                stat: originals[index],
                restoreKey: batch.files[index].restore_key,
              },
              "applied",
            );
          } catch {
            stopped = path;
            break;
          }
        }
        return this.result(cwd, id, key, stopped);
      }),

    cancelTextReplacementPreview: (id: string, key: string) => {
      if (this.preview?.id === id && this.preview.key === key)
        this.resetPreview();
    },

    textReplacementStatus: (id: string) =>
      this.readJournal(id, (cwd) => this.status(cwd, id)),

    readTextReplacementBackup: (id: string, key: string, backupKey: string) =>
      this.readJournal(id, async (cwd) => {
        const batch = replacementHistory(this.store, id).find(
          (operation) => operation.key === key,
        );
        const file = batch?.files.find(
          ({ restore_key }) => restore_key === backupKey,
        );
        if (!file) throw staleReplacement();
        const { path, before } = file;
        const live = cwd
          ? await readReplacementFile(cwd, path).catch(() => undefined)
          : undefined;
        return { path, before, current: live?.content };
      }),

    restoreTextReplacement: (id: string, key: string, restoreKey: string) =>
      this.locked(id, async (cwd, checkOwner) => {
        this.available(id);
        const batch = replacementHistory(this.store, id).find(
          (operation) => operation.key === key,
        );
        const file = batch?.files.find(
          ({ restore_key }) => restore_key === restoreKey,
        );
        if (!batch || !file) throw staleReplacement();
        const { path, after, applied_version, before } = file;
        const current = await readReplacementFile(cwd, path);
        if (
          fileIdentity(current.stat) !== applied_version ||
          fileTextVersion(current.content) !== after
        )
          throw staleReplacement(path);
        await this.clearStaging(cwd, batch);
        const staging = await createReplacementStaging(cwd);
        recordStaging(this.store, key, staging);
        try {
          await this.save(
            cwd,
            id,
            batch,
            staging,
            checkOwner,
            {
              path,
              expected: current.content,
              value: before,
              stat: current.stat,
              restoreKey,
            },
            "restored",
          );
        } catch {
          return this.result(cwd, id, key, path);
        }
        return this.result(cwd, id, key);
      }),
  };
}
