import type { SnapshotPairRead } from "../../../src/modules/preview/sqliteSnapshot.ts";
import { call } from "../../shared/bridge.ts";
import type { SnapshotWorkerReply } from "./snapshot.worker.ts";
import type { SchemaReply, SchemaRequest } from "./snapshotSchema.ts";
import type {
  RowComparisonReply,
  RowComparisonRequest,
} from "./snapshotRowComparison.ts";

const COMPARISON_TIMEOUT_MS = 8_000;
export type SnapshotComparisonFailure =
  | Exclude<SnapshotPairRead, { kind: "sqlite" }>
  | { kind: "timedOut" }
  | { kind: "failed" };

// A renderer cancellation cannot remove a read already in the worktree queue.
const activeReads = new Map<string, Promise<SnapshotPairRead>>();

async function readSnapshotPair(
  session: string,
  beforePath: string,
  afterPath: string,
  signal: AbortSignal,
) {
  let activeRead = activeReads.get(session);
  while (activeRead) {
    await activeRead.catch(() => undefined);
    signal.throwIfAborted();
    activeRead = activeReads.get(session);
  }
  signal.throwIfAborted();

  const read = call("sqliteSnapshotPair", session, beforePath, afterPath);
  activeReads.set(session, read);
  try {
    return await read;
  } finally {
    activeReads.delete(session);
  }
}

async function compareSnapshotPair<Result>(
  session: string,
  beforePath: string,
  afterPath: string,
  signal: AbortSignal,
  operation:
    | { kind: "compareSchema" }
    | { kind: "compareRows"; tableId: string },
  readReply: (reply: SnapshotWorkerReply) => Result | undefined,
): Promise<Result | SnapshotComparisonFailure> {
  const snapshot = await readSnapshotPair(
    session,
    beforePath,
    afterPath,
    signal,
  );
  signal.throwIfAborted();
  if (snapshot.kind !== "sqlite") return snapshot;

  const worker = new Worker(new URL("./snapshot.worker.ts", import.meta.url), {
    type: "module",
  });
  const request: SchemaRequest | RowComparisonRequest = {
    ...operation,
    before: snapshot.before,
    after: snapshot.after,
  };
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<Result | SnapshotComparisonFailure>(
      (resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        deadline = setTimeout(
          () => resolve({ kind: "timedOut" }),
          COMPARISON_TIMEOUT_MS,
        );
        worker.onmessage = ({ data }: MessageEvent<SnapshotWorkerReply>) =>
          resolve(readReply(data) ?? { kind: "failed" });
        worker.onerror = () => resolve({ kind: "failed" });
        worker.onmessageerror = () => resolve({ kind: "failed" });
        worker.postMessage(request, [request.before, request.after]);
      },
    );
  } finally {
    clearTimeout(deadline);
    if (abort) signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}

export type SchemaComparison = SchemaReply | SnapshotComparisonFailure;

export function compareSnapshotSchemas(
  session: string,
  beforePath: string,
  afterPath: string,
  signal: AbortSignal,
): Promise<SchemaComparison> {
  return compareSnapshotPair(
    session,
    beforePath,
    afterPath,
    signal,
    { kind: "compareSchema" },
    (reply) => (reply.kind === "schemaCompared" ? reply.comparison : undefined),
  );
}

export type RowComparison = RowComparisonReply | SnapshotComparisonFailure;

export function compareSnapshotRows(
  session: string,
  beforePath: string,
  afterPath: string,
  tableId: string,
  signal: AbortSignal,
): Promise<RowComparison> {
  return compareSnapshotPair(
    session,
    beforePath,
    afterPath,
    signal,
    { kind: "compareRows", tableId },
    (reply) => (reply.kind === "rowsCompared" ? reply.comparison : undefined),
  );
}
