import type { Store } from "../../store.ts";
import { fileTextVersion } from "../editor/location.ts";
import { gitReadLocalText } from "../git/cli.ts";
import { changes, content } from "../git/diff.ts";
import { settleTogether } from "../git/settle.ts";
import { revision } from "../git/validation.ts";
import {
  type LocalWorkItemLink,
  type LocalWorkItemOperation,
  type LocalWorkItemSelection,
  localWorkItemOperation,
} from "./contracts.ts";
import {
  LocalWorkItemsRepository,
  type SaveLocalWorkItemResult,
} from "./repository.ts";

type ReadWorktree = <T>(
  sessionId: string,
  read: (cwd: string) => Promise<T>,
) => Promise<T>;

export function localWorkItemsApi(
  store: Store,
  readWorktree: ReadWorktree,
  hasCheckpoint: (sessionId: string, tree: string) => boolean,
) {
  const repository = new LocalWorkItemsRepository(store.db);
  const saving = new Map<
    string,
    {
      operation: LocalWorkItemOperation;
      result: Promise<SaveLocalWorkItemResult>;
    }
  >();

  async function selectedLink(
    sessionId: string,
    cwd: string,
    id: string,
    selection: LocalWorkItemSelection,
  ): Promise<LocalWorkItemLink | undefined> {
    const session = store.get(sessionId);
    const { base, target, path, oldPath, status, version } = selection;
    if (
      !(base === session.base || hasCheckpoint(sessionId, base)) ||
      !hasCheckpoint(sessionId, target)
    )
      return;
    const sourceTree =
      base === session.base
        ? revision(
            await gitReadLocalText(cwd, [
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${base}^{tree}`,
            ]),
          )
        : base;
    const files = await changes(cwd, sourceTree, target, true, "local-history");
    const file = files.find(
      (candidate) =>
        !candidate.unsupportedLabel &&
        candidate.path === path &&
        candidate.oldPath === oldPath &&
        candidate.status === status &&
        candidate.version === version,
    );
    if (!file) return;
    const [before, after] = await settleTogether([
      content(cwd, sourceTree, oldPath, {}),
      content(cwd, target, path, {}),
    ]);
    if (
      fileTextVersion(before) !== selection.beforeVersion ||
      fileTextVersion(after) !== selection.afterVersion
    )
      return;
    return {
      id,
      sourceBase: base,
      base: sourceTree,
      target,
      path,
      oldPath,
      status,
      modeChange: file.modeChange,
    };
  }

  async function save(
    sessionId: string,
    operation: LocalWorkItemOperation,
  ): Promise<SaveLocalWorkItemResult> {
    const replay = repository.replayed(sessionId, operation);
    if (replay) return replay;
    if (operation.kind === "status" || !operation.link)
      return repository.save(sessionId, operation);

    const { id, selection } = operation.link;
    const link = await readWorktree(sessionId, (cwd) =>
      selectedLink(sessionId, cwd, id, selection),
    ).catch(() => undefined);
    if (!link) return { kind: "selection-unavailable" };
    return repository.save(sessionId, operation, link);
  }

  return {
    localWorkItems(sessionId: string) {
      store.get(sessionId);
      return repository.list(sessionId);
    },
    async saveLocalWorkItem(
      sessionId: string,
      request: LocalWorkItemOperation,
    ) {
      store.get(sessionId);
      const operation = localWorkItemOperation.parse(request);
      const key = JSON.stringify([sessionId, operation.operationId]);
      const pending = saving.get(key);
      if (pending) {
        if (JSON.stringify(pending.operation) !== JSON.stringify(operation))
          throw Error("同じ操作 ID の内容が一致しません。");
        return pending.result;
      }
      const result = save(sessionId, operation);
      saving.set(key, { operation, result });
      try {
        return await result;
      } finally {
        saving.delete(key);
      }
    },
    async localWorkItemSaveResult(sessionId: string, operationId: string) {
      store.get(sessionId);
      const key = JSON.stringify([sessionId, operationId]);
      await saving.get(key)?.result.catch(() => {});
      return repository.savedResult(sessionId, operationId);
    },
    async localWorkItemDiff(sessionId: string, itemId: string, linkId: string) {
      store.get(sessionId);
      const link = repository.link(sessionId, itemId, linkId);
      if (!link) return { kind: "unavailable" } as const;
      try {
        return await readWorktree(sessionId, async (cwd) => {
          const [before, after] = await settleTogether([
            content(cwd, link.base, link.oldPath, {}),
            content(cwd, link.target, link.path, {}),
          ]);
          return { kind: "diff", before, after } as const;
        });
      } catch {
        return { kind: "unavailable" } as const;
      }
    },
  };
}
