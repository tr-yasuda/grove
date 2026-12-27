import type { SnapshotRead } from "../../../src/modules/preview/sqliteSnapshot.ts";
import { call } from "../../shared/bridge.ts";
import type { MigrationReply, MigrationRequest } from "./snapshotMigration.ts";

const MIGRATION_TIMEOUT_MS = 8_000;

export type MigrationResult =
  | MigrationReply
  | Exclude<SnapshotRead, { kind: "text" | "sqlite" }>
  | { kind: "unreadable" | "timedOut" };

// Aborting the renderer cannot remove an accepted read from the worktree queue.
const snapshotReads = new Map<string, Promise<SnapshotRead>>();

async function waitForRead(read: Promise<SnapshotRead>, signal: AbortSignal) {
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

async function readSnapshot(
  session: string,
  path: string,
  signal: AbortSignal,
) {
  let previousRead = snapshotReads.get(session);
  while (previousRead) {
    await waitForRead(previousRead, signal).catch(() =>
      signal.throwIfAborted(),
    );
    previousRead = snapshotReads.get(session);
  }
  signal.throwIfAborted();
  const read = call("sqliteSnapshot", session, path).finally(() =>
    snapshotReads.delete(session),
  );
  snapshotReads.set(session, read);
  return waitForRead(read, signal);
}

export async function runSnapshotMigration(
  session: string,
  path: string,
  source: string,
  signal: AbortSignal,
): Promise<MigrationResult> {
  let snapshot: SnapshotRead;
  try {
    snapshot = await readSnapshot(session, path, signal);
  } catch {
    signal.throwIfAborted();
    return { kind: "unreadable" };
  }
  signal.throwIfAborted();
  if (snapshot.kind === "text") return { kind: "invalid" };
  if (snapshot.kind !== "sqlite") return snapshot;

  const worker = new Worker(new URL("./migration.worker.ts", import.meta.url), {
    type: "module",
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<MigrationResult>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      timeout = setTimeout(
        () => resolve({ kind: "timedOut" }),
        MIGRATION_TIMEOUT_MS,
      );
      worker.onmessage = ({ data }: MessageEvent<MigrationReply>) =>
        resolve(data);
      worker.onerror = () => resolve({ kind: "failed" });
      worker.onmessageerror = () => resolve({ kind: "failed" });
      const request: MigrationRequest = { source, bytes: snapshot.bytes };
      worker.postMessage(request, [request.bytes]);
    });
  } finally {
    clearTimeout(timeout);
    if (abort) signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
