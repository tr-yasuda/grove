import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access } from "node:fs/promises";
import { dirname, join } from "node:path";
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
  StaleReplacement,
  type PlannedReplacement,
  type TextReplacementRequest,
} from "./replacementPlan.ts";
import {
  assertRenameSnapshot,
  prepareSymbolRename,
  symbolRenameInventory,
  type SymbolRenameRequest,
} from "./symbolRenamePlan.ts";
import {
  JavaExternalizationRejected,
  prepareJavaExternalization,
  type JavaExternalizationRequest,
} from "./javaExternalizationPlan.ts";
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
  restoreAfter?: string;
  backupKey?: string;
  durabilityUnconfirmed?: true;
};

type BatchResult = {
  key: string;
  files: ReplacementFileResult[];
  stopped?: string;
};
export type ReplacementResult = BatchResult & { previous?: BatchResult };

class ReplacementNotStarted extends Error {}

function hasOnlyTrailingJavaComments(before: string, current: string) {
  if (!current.startsWith(before)) return false;
  const extra = current.slice(before.length);
  // Java translates Unicode escapes before it recognizes line comments.
  return (
    (/[\r\n]$/.test(before) || /^[\r\n]/.test(extra)) &&
    !extra.includes("\\u") &&
    extra.split(/\r\n|\r|\n/).every((line) => /^[ \t\f]*(?:\/\/|$)/.test(line))
  );
}

type ReplacementPlan =
  | { kind: "text"; files: PlannedReplacement[] }
  | { kind: "rename"; files: PlannedReplacement[]; rename: SymbolRenameRequest }
  | Awaited<ReturnType<typeof prepareJavaExternalization>>;

export class ProjectReplace {
  private preview?: {
    id: string;
    key: string;
    plan: ReplacementPlan;
  };
  private previewRequest = 0;
  private externalization?: {
    id: string;
    requestId?: string;
    controller: AbortController;
  };
  private readonly pendingAnalyses = new Set<Promise<unknown>>();
  private readonly store: Store;
  private readonly busy: (id: string) => boolean;

  constructor(store: Store, busy: (id: string) => boolean) {
    this.store = store;
    this.busy = busy;
  }

  resetPreview() {
    this.externalization?.controller.abort();
    this.previewRequest++;
    this.preview = undefined;
  }

  async shutdown() {
    this.resetPreview();
    await Promise.allSettled(this.pendingAnalyses);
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
    const withoutNewReference = new Set<string>();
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
        batch.reverse_restore &&
        (prepared !== restored || file.restored_synced) &&
        (current.content === before ||
          (path.endsWith(".java") &&
            !file.applied &&
            !file.applied_version &&
            hasOnlyTrailingJavaComments(before, current.content)))
      )
        withoutNewReference.add(path);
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
    if (batch.reverse_restore) {
      for (const [index, file] of files.entries()) {
        if (!file.restoreKey) continue;
        const restoreAfter = files
          .slice(index + 1)
          .find(({ path }) => !withoutNewReference.has(path))?.path;
        if (!restoreAfter) continue;
        file.restoreAfter = restoreAfter;
        file.backupKey = file.restoreKey;
        file.restoreKey = undefined;
      }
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
    let version: string | undefined;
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
      renamed: (renamed) => {
        version = fileIdentity(renamed);
        markReplacementFile(this.store, key, path, action, { version });
      },
      verify: checkOwner,
      beforeRename: () => this.available(id),
    });
    markReplacementFile(this.store, key, path, action, { synced: true });
    return version;
  }

  private async result(cwd: string, id: string, key: string, stopped?: string) {
    if (stopped) recordInterruption(this.store, key, stopped);
    const result = await this.status(cwd, id);
    if (!result) throw Error("置換の復元記録が見つかりません。");
    return result;
  }

  private async review<Plan extends ReplacementPlan>(
    id: string,
    prepare: () => Promise<Plan>,
  ) {
    this.resetPreview();
    const request = this.previewRequest;
    const plan = await prepare();
    if (request !== this.previewRequest) throw staleReplacement();
    const key = randomUUID();
    this.preview = { id, key, plan };
    return {
      key,
      files: plan.files.map(({ path, changes }) => ({ path, changes })),
      plan,
    };
  }

  private async reviewUnderLock(
    id: string,
    prepare: (cwd: string) => Promise<ReplacementPlan>,
  ) {
    const { key, files } = await this.review(id, () =>
      this.locked(id, (cwd) => {
        this.available(id);
        return prepare(cwd);
      }),
    );
    return { key, files };
  }

  private async apply(id: string, key: string, kind: ReplacementPlan["kind"]) {
    let journaled = false;
    try {
      return await this.locked(id, async (cwd, checkOwner) => {
        this.available(id);
        const preview = this.preview;
        if (
          preview?.id !== id ||
          preview.key !== key ||
          preview.plan.kind !== kind
        )
          throw staleReplacement();
        const { plan } = preview;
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
          if (plan.kind !== "text") {
            const target = join(cwd, path);
            await Promise.all([
              access(target, constants.W_OK),
              access(dirname(target), constants.W_OK | constants.X_OK),
            ]);
          }
          originals.push(current.stat);
        }
        const previous = await this.status(cwd, id);
        const recoverable = [previous, previous?.previous].find((batch) =>
          batch?.files.some(
            ({ restoreKey, backupKey }) => !!(restoreKey || backupKey),
          ),
        );
        if (plan.kind === "rename")
          await assertRenameSnapshot(cwd, plan.rename);
        if (plan.kind === "java-externalization") await plan.verify(cwd);
        this.available(id);
        beginReplacement(this.store, id, key, plan.files, {
          keep: recoverable?.key,
          reverseRestore: plan.kind === "java-externalization",
        });
        journaled = true;
        const batch = replacementHistory(this.store, id)[0];
        const staging = await createReplacementStaging(cwd);
        recordStaging(this.store, key, staging);
        let stopped: string | undefined;
        let appliedBundleVersion: string | undefined;
        for (const [index, { path, before, after }] of plan.files.entries()) {
          const verify =
            plan.kind === "java-externalization" && index > 0
              ? async () => {
                  await checkOwner();
                  await plan.verify(cwd);
                  const bundle = plan.files[0];
                  const current = await readReplacementFile(cwd, bundle.path);
                  if (
                    current.content !== bundle.after ||
                    fileIdentity(current.stat) !== appliedBundleVersion
                  )
                    throw staleReplacement(bundle.path);
                }
              : checkOwner;
          try {
            const savedVersion = await this.save(
              cwd,
              id,
              batch,
              staging,
              verify,
              {
                path,
                expected: before,
                value: after,
                stat: originals[index],
                restoreKey: batch.files[index].restore_key,
              },
              "applied",
            );
            if (plan.kind === "java-externalization" && index === 0)
              appliedBundleVersion = savedVersion;
          } catch {
            stopped = path;
            break;
          }
        }
        return this.result(cwd, id, key, stopped);
      });
    } catch (error) {
      if (
        kind !== "text" &&
        !journaled &&
        !(error instanceof StaleReplacement)
      ) {
        if (this.preview?.id === id && this.preview.key === key)
          this.resetPreview();
        throw new ReplacementNotStarted();
      }
      throw error;
    }
  }

  private async applyReviewedReplacement(
    id: string,
    key: string,
    kind: "rename" | "java-externalization",
  ) {
    try {
      return {
        status: "recorded" as const,
        result: await this.apply(id, key, kind),
      };
    } catch (error) {
      if (error instanceof StaleReplacement)
        return { status: "stale" as const };
      if (error instanceof ReplacementNotStarted)
        return { status: "notStarted" as const };
      throw error;
    }
  }

  readonly api = {
    symbolRenameInventory: (id: string) =>
      this.locked(id, symbolRenameInventory),

    previewSymbolRename: (id: string, input: SymbolRenameRequest) =>
      this.reviewUnderLock(id, async (cwd) => ({
        kind: "rename",
        files: await prepareSymbolRename(cwd, input),
        rename: input,
      })),

    previewJavaExternalization: async (
      id: string,
      input: JavaExternalizationRequest,
      requestId?: string,
    ) => {
      const controller = new AbortController();
      const { signal } = controller;
      const result = this.review(id, () => {
        this.externalization = { id, requestId, controller };
        return prepareJavaExternalization(
          (read) => {
            signal.throwIfAborted();
            return this.locked(id, (cwd) => {
              signal.throwIfAborted();
              this.available(id);
              return read(cwd);
            });
          },
          input,
          signal,
        );
      });
      this.pendingAnalyses.add(result);
      try {
        const { key, files, plan } = await result;
        return {
          status: "ready" as const,
          key,
          files,
          inspected: plan.inspected,
        };
      } catch (error) {
        return {
          status: signal.aborted
            ? ("cancelled" as const)
            : error instanceof StaleReplacement
              ? ("stale" as const)
              : error instanceof JavaExternalizationRejected
                ? error.status
                : ("unreadable" as const),
        };
      } finally {
        this.pendingAnalyses.delete(result);
        if (this.externalization?.controller === controller)
          this.externalization = undefined;
      }
    },

    cancelJavaExternalizationPreview: (id: string, requestId: string) => {
      if (
        this.externalization?.id === id &&
        this.externalization.requestId === requestId
      )
        this.resetPreview();
    },

    previewTextReplacement: (id: string, input: TextReplacementRequest) =>
      this.reviewUnderLock(id, async (cwd) => ({
        kind: "text",
        files: await prepareReplacement(cwd, input),
      })),

    applyTextReplacement: (id: string, key: string) =>
      this.apply(id, key, "text"),

    applySymbolRename: (id: string, key: string) =>
      this.applyReviewedReplacement(id, key, "rename"),

    applyJavaExternalization: (id: string, key: string) =>
      this.applyReviewedReplacement(id, key, "java-externalization"),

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
        const verify = async () => {
          await checkOwner();
          if (!batch.reverse_restore) return;
          const status = await this.batchStatus(cwd, batch);
          const blocker = status.files.find(
            ({ path }) => path === file.path,
          )?.restoreAfter;
          if (blocker) throw staleReplacement(blocker);
        };
        if (batch.reverse_restore) await verify();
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
            verify,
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
