import { afterEach, expect, it, vi } from "vitest";
import type { SnapshotRead } from "../../../src/modules/preview/sqliteSnapshot.ts";
import { deferred } from "../../../test/deferred.ts";
import { call } from "../../shared/bridge.ts";
import { runSnapshotMigration } from "./runSnapshotMigration.ts";

vi.mock("../../shared/bridge.ts", () => ({ call: vi.fn() }));

const snapshot: SnapshotRead = { kind: "sqlite", bytes: new ArrayBuffer(100) };
const workers: MigrationWorker[] = [];

class MigrationWorker {
  constructor() {
    workers.push(this);
  }
  onmessage: ((event: MessageEvent<unknown>) => void) | undefined;
  postMessage = vi.fn();
  terminate = vi.fn();
}

afterEach(() => {
  workers.length = 0;
  vi.mocked(call).mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("中止した読み取りを待つ間に同じセッションの読み取りを重ねない", async () => {
  vi.stubGlobal("Worker", MigrationWorker);
  const read = deferred<SnapshotRead>();
  vi.mocked(call)
    .mockReturnValueOnce(read.promise)
    .mockResolvedValue({ kind: "unsafe" });
  const previous = new AbortController();
  const first = runSnapshotMigration(
    "session",
    "first.db",
    "SELECT 1;",
    previous.signal,
  );
  const cancelledRead = first.catch((cause: unknown) => cause);
  previous.abort();
  const next = new AbortController();
  const second = runSnapshotMigration(
    "session",
    "next.db",
    "SELECT 1;",
    next.signal,
  );
  expect(call).toHaveBeenCalledTimes(1);
  expect(await cancelledRead).toMatchObject({ name: "AbortError" });
  read.resolve(snapshot);
  await expect(second).resolves.toEqual({ kind: "unsafe" });
  expect(call).toHaveBeenLastCalledWith("sqliteSnapshot", "session", "next.db");
  expect(workers).toHaveLength(0);
});

it("Worker の期限に達したら終了し後から届く結果を採用しない", async () => {
  vi.stubGlobal("Worker", MigrationWorker);
  vi.useFakeTimers();
  vi.mocked(call).mockResolvedValue(snapshot);
  const result = runSnapshotMigration(
    "session",
    "snapshot.db",
    "SELECT 1;",
    new AbortController().signal,
  );
  await vi.advanceTimersByTimeAsync(8_000);
  expect(workers).toHaveLength(1);
  const [worker] = workers;
  expect(worker.terminate).toHaveBeenCalledOnce();
  worker.onmessage?.(
    new MessageEvent("message", { data: { kind: "compared", changes: [] } }),
  );
  await expect(result).resolves.toEqual({ kind: "timedOut" });
});
