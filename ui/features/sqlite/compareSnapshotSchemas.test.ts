import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import type { SnapshotPairRead } from "../../../src/modules/preview/sqliteSnapshot.ts";
import { compareSnapshotSchemas } from "./compareSnapshotSchemas.ts";

afterEach(() => vi.unstubAllGlobals());

it("読み取り待ちの同じ作業ツリーでは中止済みの比較を追加で送らない", async () => {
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
  const latest = compareSnapshotSchemas(
    "session-id",
    "baseline.sqlite",
    "chosen.sqlite",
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
