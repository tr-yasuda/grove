import { expect, it } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { kustomizeReview } from "./review.ts";

const request = { base: "a".repeat(40), root: "deploy", overlay: "production" };

it("中断は要求 ID が一致した比較だけに届き、終了処理が残りの比較を待つ", async () => {
  const registry = new Map<
    string,
    { release: () => void; signal?: AbortSignal }
  >();
  const review = kustomizeReview(
    async (session, read, signal) => {
      const queued = deferred<void>();
      registry.set(session, { release: () => queued.resolve(), signal });
      await queued.promise;
      signal?.throwIfAborted();
      return read("/unused");
    },
    () => "/unused",
  );

  const first = review.api.compareKustomize("first", request, "one");
  const second = review.api.compareKustomize("second", request, "two");
  expect(await review.api.compareKustomize("first", request, "repeat")).toEqual(
    { kind: "busy" },
  );
  review.api.cancelKustomize("first", "old");
  expect(registry.get("first")?.signal?.aborted).toBe(false);
  review.api.cancelKustomize("first", "one");
  expect(registry.get("first")?.signal?.aborted).toBe(true);
  expect(registry.get("second")?.signal?.aborted).toBe(false);
  registry.get("first")?.release();
  expect(await first).toEqual({ kind: "cancelled" });

  let stopped = false;
  const shutdown = review.shutdown().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  expect(registry.get("second")?.signal?.aborted).toBe(true);
  expect(await review.api.compareKustomize("third", request, "three")).toEqual({
    kind: "unavailable",
  });
  registry.get("second")?.release();
  expect(await second).toEqual({ kind: "cancelled" });
  await shutdown;
  expect(stopped).toBe(true);
});
