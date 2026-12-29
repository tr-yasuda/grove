import type { Store } from "../../store.ts";
import { withWorktreeLock } from "../git/serialize.ts";
import { assertOwner } from "../git/worktrees.ts";
import { MAX_JPA_SOURCE_BYTES } from "./jpaDeclarations.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  type JavaSourceSnapshot,
} from "./jpaSources.ts";
import { parseSpringKafkaSources } from "./springKafkaParser.ts";

const MAX_CONCURRENT_KAFKA_SCANS = 2;
export const MAX_KAFKA_SOURCE_BYTES = MAX_JPA_SOURCE_BYTES;

export class SpringKafkaTopics {
  private closing = false;
  private readonly active = new Map<
    string,
    { session: string; cancel: AbortController; result: Promise<unknown> }
  >();

  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  readonly api = {
    springKafkaTopics: async (
      session: string,
      path: string,
      requestId: string,
      source: string,
    ) => {
      if (this.closing) return { kind: "cancelled" } as const;
      if (
        this.active.size >= MAX_CONCURRENT_KAFKA_SCANS ||
        this.active.has(requestId)
      )
        return { kind: "busy" } as const;
      const { cwd, repo } = this.store.get(session);
      const cancel = new AbortController();
      const { signal } = cancel;
      const verify = () => assertOwner(cwd, repo, undefined, undefined, signal);
      const result = (async () => {
        const topics = await searchSpringKafkaTopics(
          cwd,
          path,
          source,
          signal,
          verify,
        );
        await verify();
        signal.throwIfAborted();
        return topics;
      })();
      this.active.set(requestId, { session, cancel, result });
      try {
        return await result;
      } catch (error) {
        if (!signal.aborted) throw error;
        return { kind: "cancelled" } as const;
      } finally {
        this.active.delete(requestId);
      }
    },
    cancelSpringKafkaTopics: (session: string, requestId: string) => {
      const request = this.active.get(requestId);
      if (request?.session === session) request.cancel.abort();
    },
  };

  cancelAll() {
    for (const { cancel } of this.active.values()) cancel.abort();
  }

  async shutdown() {
    this.closing = true;
    this.cancelAll();
    await Promise.allSettled(
      [...this.active.values()].map(({ result }) => result),
    );
  }
}

async function searchSpringKafkaTopics(
  cwd: string,
  path: string,
  savedSource: string,
  signal: AbortSignal,
  verifyOwnership: () => Promise<void>,
) {
  const directory = /^((?:.*\/)?src\/(?:main|test)\/java)\//su.exec(path)?.[1];
  if (!directory) return { kind: "outsideJavaRoots" } as const;
  if (Buffer.byteLength(savedSource) > MAX_KAFKA_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;

  const snapshot = await withWorktreeLock(cwd, async () => {
    signal.throwIfAborted();
    await verifyOwnership();
    return collectJpaSources(cwd, { path, directory }, "java", signal);
  });
  if (snapshot.kind !== "sources") return snapshot;
  if (snapshot.skipped) return { kind: "incomplete" } as const;
  if (
    snapshot.sources.find((file) => file.path === path)?.content !== savedSource
  )
    return { kind: "sourceChanged" } as const;

  const parsed = await parseSpringKafkaSources(snapshot.sources, signal);
  if (parsed.kind !== "occurrences") return parsed;
  const occurrences = parsed.occurrences.map(
    ({ sourceIndex, ...occurrence }) => {
      const file = snapshot.sources[sourceIndex];
      return { ...occurrence, path: file.path, version: file.version };
    },
  );
  const origins = occurrences.filter((occurrence) => occurrence.path === path);
  const topicsSent = new Set<string>();
  const topicsReceived = new Set<string>();
  for (const { direction, topic } of origins)
    if (topic) (direction === "send" ? topicsSent : topicsReceived).add(topic);
  const candidates = occurrences.filter(
    ({ topic, direction }) =>
      topic !== undefined &&
      (direction === "send" ? topicsReceived : topicsSent).has(topic),
  );
  const javaSnapshot: JavaSourceSnapshot = {
    path,
    directory,
    version: javaSourceSnapshotVersion(snapshot.sources),
    purpose: "kafkaTopics",
  };
  return { kind: "topics", origins, candidates, javaSnapshot } as const;
}
