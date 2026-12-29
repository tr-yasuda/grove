import type { Store } from "../../../store.ts";
import { withWorktreeLock } from "../../git/serialize.ts";
import { assertOwner } from "../../git/worktrees.ts";
import { MAX_JPA_SOURCE_BYTES } from "../jpaDeclarations.ts";
import { collectJpaSources, javaSourceSnapshotVersion } from "../jpaSources.ts";
import { scanCdiSources } from "./parse.ts";

export const MAX_CDI_SOURCE_BYTES = MAX_JPA_SOURCE_BYTES;
const MAX_ACTIVE_CDI_SCANS = 2;

export function cdiNavigation(store: Store) {
  let closing = false;
  const active = new Map<
    string,
    { session: string; controller: AbortController; task: Promise<unknown> }
  >();

  return {
    searchCdiInjection: async (
      session: string,
      path: string,
      requestId: string,
      source: string,
      offset: number,
    ) => {
      if (closing) return { kind: "cancelled" } as const;
      if (active.size >= MAX_ACTIVE_CDI_SCANS || active.has(requestId))
        return { kind: "busy" } as const;
      const { cwd, repo } = store.get(session);
      const controller = new AbortController();
      const { signal } = controller;
      const verify = () => assertOwner(cwd, repo, undefined, undefined, signal);
      const task = search(cwd, path, source, offset, signal, verify);
      active.set(requestId, { session, controller, task });
      try {
        const result = await task;
        await verify();
        signal.throwIfAborted();
        return result;
      } catch (error) {
        if (!signal.aborted) throw error;
        return { kind: "cancelled" } as const;
      } finally {
        active.delete(requestId);
      }
    },
    cancelCdiInjection: (session: string, requestId: string) => {
      const request = active.get(requestId);
      if (request?.session === session) request.controller.abort();
    },
    cancelAll() {
      for (const { controller } of active.values()) controller.abort();
    },
    async shutdown() {
      closing = true;
      this.cancelAll();
      await Promise.allSettled([...active.values()].map(({ task }) => task));
    },
  };
}

async function search(
  cwd: string,
  path: string,
  source: string,
  offset: number,
  signal: AbortSignal,
  verify: () => Promise<void>,
) {
  const directory = /^((?:.*\/)?src\/main\/java)\//u.exec(path)?.[1];
  if (!directory) return { kind: "outsideRoot" } as const;
  if (Buffer.byteLength(source) > MAX_CDI_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;
  signal.throwIfAborted();
  let cancelWait: () => void;
  const queued = withWorktreeLock(cwd, async () => {
    // After the lock is acquired, cancellation must wait for the read to close.
    signal.removeEventListener("abort", cancelWait);
    signal.throwIfAborted();
    await verify();
    return collectJpaSources(cwd, { path, directory }, "cdi", signal);
  });
  const cancelled = new Promise<never>((_resolve, reject) => {
    cancelWait = () => reject(signal.reason);
    signal.addEventListener("abort", cancelWait, { once: true });
  });
  const snapshot = await Promise.race([queued, cancelled]);
  if (snapshot.kind !== "sources") return snapshot;
  if (snapshot.skipped) return { kind: "incomplete" } as const;
  const active = snapshot.sources.findIndex((file) => file.path === path);
  if (snapshot.sources[active]?.content !== source)
    return { kind: "sourceChanged" } as const;
  const parsed = await scanCdiSources(snapshot.sources, active, offset, signal);
  if (parsed.kind !== "matches") return parsed;
  return {
    ...parsed,
    candidates: parsed.candidates.map(
      ({ sourceIndex, offset, ...candidate }) => {
        const file = snapshot.sources[sourceIndex];
        const prefix = file.content.replace(/^\ufeff/u, "").slice(0, offset);
        const lines = prefix.split(/\r\n?|\n/u);
        return {
          ...candidate,
          path: file.path,
          version: file.version,
          line: lines.length,
          column: lines[lines.length - 1].length + 1,
        };
      },
    ),
    javaSnapshot: {
      path,
      directory,
      version: javaSourceSnapshotVersion(snapshot.sources),
      purpose: "cdi" as const,
    },
  };
}
