import { editorLines } from "../../editor/location.ts";
import type { Store } from "../../../store.ts";
import { withWorktreeLock } from "../../git/serialize.ts";
import { assertOwner } from "../../git/worktrees.ts";
import { MAX_JPA_SOURCE_BYTES } from "../jpaDeclarations.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  mainJavaRoot,
  type JavaSourceSnapshot,
  type JpaSource,
} from "../jpaSources.ts";
import { scanSpringBeans } from "./parse.ts";

export const MAX_SPRING_BEAN_SOURCE_BYTES = MAX_JPA_SOURCE_BYTES;
const MAX_ACTIVE_SPRING_BEAN_SCANS = 2;

export function springBeanNavigation(store: Store) {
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
    api: {
      springBeanCandidates: async (
        session: string,
        path: string,
        requestId: string,
        source: string,
        offset: number,
      ) => {
        if (closing) return { kind: "cancelled" } as const;
        if (
          active.size >= MAX_ACTIVE_SPRING_BEAN_SCANS ||
          active.has(requestId) ||
          [...active.values()].some((request) => request.session === session)
        ) {
          return { kind: "busy" } as const;
        }
        const { cwd, repo, archived } = store.get(session);
        if (archived) return { kind: "cancelled" } as const;
        const controller = new AbortController();
        const { signal } = controller;
        const verify = () =>
          assertOwner(cwd, repo, undefined, undefined, signal);
        const result = (async () => {
          const result = await search(
            session,
            cwd,
            path,
            source,
            offset,
            signal,
            verify,
          );
          signal.throwIfAborted();
          if (store.get(session).archived)
            return { kind: "cancelled" } as const;
          return result;
        })();
        active.set(requestId, { session, controller, result });
        try {
          return await result;
        } catch (error) {
          if (!signal.aborted) throw error;
          return { kind: "cancelled" } as const;
        } finally {
          active.delete(requestId);
        }
      },
      cancelSpringBeanCandidates: (session: string, requestId: string) => {
        const request = active.get(requestId);
        if (request?.session === session) request.controller.abort();
      },
    },
    cancelAll,
    async shutdown() {
      closing = true;
      cancelAll();
      await Promise.allSettled(
        [...active.values()].map(({ result }) => result),
      );
    },
  };
}

async function search(
  session: string,
  cwd: string,
  path: string,
  source: string,
  offset: number,
  signal: AbortSignal,
  verify: () => Promise<void>,
) {
  const directory = mainJavaRoot(path);
  if (!directory) return { kind: "outsideRoot" } as const;
  if (Buffer.byteLength(source) > MAX_SPRING_BEAN_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;
  signal.throwIfAborted();
  let stopWaiting: () => void;
  const queued = withWorktreeLock(cwd, async () => {
    // 取得済みの読み取りは終了を待つ。取得前だけは前の操作の完了を待たずに解析枠を返せる。
    signal.removeEventListener("abort", stopWaiting);
    signal.throwIfAborted();
    await verify();
    return collectJpaSources(
      cwd,
      { path, directory, mainJavaOnly: true },
      "java",
      signal,
    );
  });
  const cancelled = new Promise<never>((_resolve, reject) => {
    stopWaiting = () => reject(signal.reason);
    signal.addEventListener("abort", stopWaiting, { once: true });
  });
  const snapshot = await Promise.race([queued, cancelled]);
  if (snapshot.kind !== "sources") return snapshot;
  if (snapshot.skipped) return { kind: "incomplete" } as const;
  const active = snapshot.sources.findIndex((file) => file.path === path);
  if (snapshot.sources[active]?.content !== source)
    return { kind: "sourceChanged" } as const;
  const offsetWithoutBom = source.startsWith("\ufeff") ? offset - 1 : offset;
  if (offsetWithoutBom < 0 || offset > source.length)
    return { kind: "no-injection" } as const;
  const parsed = await scanSpringBeans(
    snapshot.sources,
    active,
    offsetWithoutBom,
    signal,
  );
  if (parsed.kind !== "matches") {
    await verify();
    return parsed;
  }
  const candidates = await locateDeclarations(
    snapshot.sources,
    parsed.candidates,
    signal,
  );
  await verify();
  const javaSnapshot: JavaSourceSnapshot = {
    path,
    directory,
    version: javaSourceSnapshotVersion(snapshot.sources, session),
    purpose: "springBeans",
  };
  return { ...parsed, candidates, javaSnapshot };
}

type Declaration = Extract<
  Awaited<ReturnType<typeof scanSpringBeans>>,
  { kind: "matches" }
>["candidates"][number];

async function locateDeclarations(
  sources: JpaSource[],
  declarations: Declaration[],
  signal: AbortSignal,
) {
  const bySource = new Map<number, Declaration[]>();
  for (const declaration of declarations) {
    const group = bySource.get(declaration.sourceIndex);
    if (group) group.push(declaration);
    else bySource.set(declaration.sourceIndex, [declaration]);
  }
  const locations = [];
  for (const [sourceIndex, group] of bySource) {
    signal.throwIfAborted();
    const { content, path, version } = sources[sourceIndex];
    const bom = content.charCodeAt(0) === 0xfeff ? 1 : 0;
    group.sort((first, second) => first.offset - second.offset);
    let index = 0;
    for await (const row of editorLines(content, 1, undefined, signal)) {
      while (index < group.length && group[index].offset + bom <= row.end) {
        const {
          sourceIndex: _sourceIndex,
          offset,
          ...declaration
        } = group[index++];
        const column = offset + bom - row.start + 1;
        if (column < 1)
          throw Error("Spring Bean の宣言位置を読み取れませんでした。");
        locations.push({
          ...declaration,
          path,
          version,
          line: row.line,
          column,
        });
      }
      if (index === group.length) break;
    }
  }
  return locations;
}
