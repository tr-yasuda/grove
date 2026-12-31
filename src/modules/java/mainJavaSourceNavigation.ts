import type { Store } from "../../store.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { MAX_JPA_SOURCE_BYTES } from "./jpaDeclarations.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  mainJavaRoot,
  type JavaSourceSnapshot,
  type JpaSource,
} from "./jpaSources.ts";

type MainJavaSnapshotPurpose = "springBeans" | "springPointcuts" | "hierarchy";
type SavedJavaSelection = {
  sources: JpaSource[];
  sourceIndex: number;
  offsetWithoutBom: number;
  snapshot: JavaSourceSnapshot;
  signal: AbortSignal;
};

const MAX_ACTIVE_MAIN_JAVA_SCANS = 2;

export function mainJavaSourceNavigation<Analysis>(
  store: Store,
  purpose: MainJavaSnapshotPurpose,
  analyze: (selection: SavedJavaSelection) => Promise<Analysis>,
) {
  const { searchWith, ...lifecycle } = mainJavaSourceSearches(store, purpose);
  return { ...lifecycle, search: searchWith(analyze) };
}

export function mainJavaSourceSearches(
  store: Store,
  purpose: MainJavaSnapshotPurpose,
) {
  let closing = false;
  const active = new Map<
    string,
    {
      session: string;
      controller: AbortController;
      result: Promise<unknown>;
    }
  >();

  function cancelAll() {
    for (const { controller } of active.values()) controller.abort();
  }

  return {
    cancelAll,
    async shutdown() {
      closing = true;
      cancelAll();
      await Promise.allSettled(
        [...active.values()].map(({ result }) => result),
      );
    },
    cancel(session: string, requestId: string) {
      const request = active.get(requestId);
      if (request?.session === session) request.controller.abort();
    },
    searchWith<Analysis>(
      analyze: (selection: SavedJavaSelection) => Promise<Analysis>,
    ) {
      return async (
        session: string,
        path: string,
        requestId: string,
        source: string,
        offset: number,
      ) => {
        if (closing) return { kind: "cancelled" } as const;
        if (
          active.size >= MAX_ACTIVE_MAIN_JAVA_SCANS ||
          active.has(requestId) ||
          [...active.values()].some((request) => request.session === session)
        )
          return { kind: "busy" } as const;
        const { cwd, repo, archived } = store.get(session);
        if (archived) return { kind: "cancelled" } as const;
        const directory = mainJavaRoot(path);
        if (!directory) return { kind: "outsideRoot" } as const;
        if (Buffer.byteLength(source) > MAX_JPA_SOURCE_BYTES)
          return { kind: "tooLarge" } as const;

        const controller = new AbortController();
        const { signal } = controller;
        const verify = () =>
          assertOwner(cwd, repo, undefined, undefined, signal);
        const result = (async () => {
          const files = await readSources(
            cwd,
            path,
            directory,
            purpose,
            verify,
            signal,
          );
          if (files.kind !== "sources") return files;
          if (files.skipped) return { kind: "incomplete" } as const;
          const sourceIndex = files.sources.findIndex(
            (file) => file.path === path,
          );
          if (files.sources[sourceIndex]?.content !== source)
            return { kind: "sourceChanged" } as const;
          const selection = await analyze({
            sources: files.sources,
            sourceIndex,
            offsetWithoutBom: source.startsWith("\ufeff") ? offset - 1 : offset,
            signal,
            snapshot: {
              path,
              directory,
              version: javaSourceSnapshotVersion(files.sources, session),
              purpose,
            },
          });
          await verify();
          return selection;
        })();
        active.set(requestId, { session, controller, result });
        try {
          const selection = await result;
          signal.throwIfAborted();
          if (store.get(session).archived)
            return { kind: "cancelled" } as const;
          return selection;
        } catch (error) {
          if (!signal.aborted) throw error;
          return { kind: "cancelled" } as const;
        } finally {
          active.delete(requestId);
        }
      };
    },
  };
}

async function readSources(
  cwd: string,
  path: string,
  directory: string,
  purpose: MainJavaSnapshotPurpose,
  verify: () => Promise<void>,
  signal: AbortSignal,
) {
  let stopWaiting: () => void;
  const queued = withWorktreeLock(cwd, async () => {
    // 読み取り開始前の取消は解析枠をすぐ返す。開始済みなら読み取りの終了を待つ。
    signal.removeEventListener("abort", stopWaiting);
    signal.throwIfAborted();
    await verify();
    return collectJpaSources(
      cwd,
      { path, directory, mainJavaOnly: true },
      purpose === "springBeans" ? "java" : "scopedJava",
      signal,
    );
  });
  const cancelled = new Promise<never>((_resolve, reject) => {
    stopWaiting = () => reject(signal.reason);
    signal.addEventListener("abort", stopWaiting, { once: true });
  });
  return Promise.race([queued, cancelled]);
}
