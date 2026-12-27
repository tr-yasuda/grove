import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { SnapshotPairRead } from "../../../src/modules/preview/sqliteSnapshot.ts";
import type { SnapshotWorkerReply } from "./snapshot.worker.ts";
import {
  compareSnapshotRows,
  compareSnapshotSchemas,
} from "./compareSnapshotPair.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("行比較とスキーマ比較を切り替えても読み取り待ちの中止済み要求を送らない", async () => {
  const old = deferred<SnapshotPairRead>();
  const failure = { kind: "invalid", side: "after" } as const;
  const invoke = vi
    .fn()
    .mockResolvedValue(failure)
    .mockReturnValueOnce(old.promise);
  vi.stubGlobal("window", { grove: { invoke } });

  const first = new AbortController();
  const opening = compareSnapshotSchemas(
    "session-id",
    "baseline.sqlite",
    "old.sqlite",
    first.signal,
  ).catch((reason: unknown) => reason);
  first.abort();
  const cancelled: Promise<unknown>[] = [];
  for (let index = 0; index < 5; index++) {
    const request = new AbortController();
    const queued = compareSnapshotSchemas(
      "session-id",
      "baseline.sqlite",
      "old.sqlite",
      request.signal,
    );
    cancelled.push(queued.catch((reason: unknown) => reason));
    request.abort();
  }
  const latest = compareSnapshotRows(
    "session-id",
    "baseline.sqlite",
    "chosen.sqlite",
    "table-id",
    new AbortController().signal,
  );
  const other = compareSnapshotSchemas(
    "another-session",
    "baseline.sqlite",
    "other.sqlite",
    new AbortController().signal,
  );

  try {
    expect(await other).toEqual(failure);
    expect(invoke.mock.calls).toEqual([
      ["sqliteSnapshotPair", "session-id", "baseline.sqlite", "old.sqlite"],
      [
        "sqliteSnapshotPair",
        "another-session",
        "baseline.sqlite",
        "other.sqlite",
      ],
    ]);
  } finally {
    old.resolve(failure);
    await Promise.all([opening, latest, ...cancelled]);
  }
  expect(await opening).toMatchObject({ name: "AbortError" });
  for (const result of await Promise.all(cancelled)) {
    expect(result).toMatchObject({ name: "AbortError" });
  }
  expect(await latest).toEqual(failure);
  expect(invoke.mock.calls.at(-1)).toEqual([
    "sqliteSnapshotPair",
    "session-id",
    "baseline.sqlite",
    "chosen.sqlite",
  ]);
});

it.each([
  "comparison",
  "unexpected",
  "error",
  "messageerror",
  "abort",
  "deadline",
] as const)(
  "比較用ワーカーの応答 %s を処理したら、比較に使ったバイト列とワーカーを手放す",
  async (event) => {
    vi.useFakeTimers();
    const before = Uint8Array.of(3).buffer;
    const after = Uint8Array.of(4).buffer;
    const invoke = vi.fn().mockResolvedValue({ kind: "sqlite", before, after });
    const request = deferred<{
      data: unknown;
      transfer: Transferable[];
      worker: ComparisonWorker;
    }>();
    const terminated = vi.fn();
    class ComparisonWorker {
      onmessage?: (message: MessageEvent<SnapshotWorkerReply>) => void;
      onerror?: () => void;
      onmessageerror?: () => void;
      terminate = terminated;
      postMessage(data: unknown, transfer: Transferable[]) {
        request.resolve({ data, transfer, worker: this });
      }
    }
    vi.stubGlobal("window", { grove: { invoke } });
    vi.stubGlobal("Worker", ComparisonWorker);
    const controller = new AbortController();
    const comparison = compareSnapshotSchemas(
      "workspace",
      "baseline.db",
      "changed.db",
      controller.signal,
    ).catch((reason: unknown) => reason);
    const { data, transfer, worker } = await request.promise;
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      "sqliteSnapshotPair",
      "workspace",
      "baseline.db",
      "changed.db",
    );
    expect(data).toEqual({ kind: "compareSchema", before, after });
    expect(transfer[0]).toBe(before);
    expect(transfer[1]).toBe(after);
    const compared = { kind: "compared" as const, changes: [] };
    const cancelled = Error("利用者が比較を中止");
    if (event === "deadline") await vi.advanceTimersByTimeAsync(7_999);
    expect(terminated).not.toHaveBeenCalled();
    if (event === "comparison")
      worker.onmessage?.(
        new MessageEvent("message", {
          data: { kind: "schemaCompared", comparison: compared },
        }),
      );
    else if (event === "unexpected")
      worker.onmessage?.(
        new MessageEvent("message", { data: { kind: "table", table: null } }),
      );
    else if (event === "error") worker.onerror?.();
    else if (event === "messageerror") worker.onmessageerror?.();
    else if (event === "abort") controller.abort(cancelled);
    else await vi.advanceTimersByTimeAsync(1);
    const failed = { kind: "failed" };
    const expected = {
      comparison: compared,
      unexpected: failed,
      error: failed,
      messageerror: failed,
      abort: cancelled,
      deadline: { kind: "timedOut" },
    };
    expect(await comparison).toEqual(expected[event]);
    expect(terminated).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);
