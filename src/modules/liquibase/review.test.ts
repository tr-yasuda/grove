import { expect, it } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { liquibaseReview } from "./review.ts";
import type { LiquibaseRequest } from "./contract.ts";

const request: LiquibaseRequest = {
  base: "c".repeat(40),
  searchRoot: ".",
  changelog: "root.xml",
};

it("同じセッションの要求を取り消し、別セッションや古い要求の取消を区別する", async () => {
  const first = deferred<void>();
  const second = deferred<void>();
  const signals = new Map<string, AbortSignal | undefined>();
  const review = liquibaseReview(
    async (session, _read, signal) => {
      signals.set(session, signal);
      await (session === "a" ? first.promise : second.promise);
      signal?.throwIfAborted();
      throw Error("Worktree unavailable");
    },
    () => false,
  );
  const active = review.api.compareLiquibase("a", request, "new");
  const parallel = review.api.compareLiquibase("b", request, "other");
  expect(await review.api.compareLiquibase("a", request, "repeat")).toEqual({
    kind: "busy",
  });
  review.api.cancelLiquibase("a", "old");
  review.api.cancelLiquibase("other", "new");
  expect(signals.get("a")?.aborted).toBe(false);
  review.api.cancelLiquibase("a", "new");
  expect(signals.get("a")?.aborted).toBe(true);
  expect(signals.get("b")?.aborted).toBe(false);
  first.resolve();
  expect(await active).toEqual({ kind: "cancelled" });
  second.resolve();
  expect(await parallel).toEqual({ kind: "unavailable" });
  const pending = review.api.compareLiquibase("b", request, "latest");
  await review.shutdown();
  expect(await pending).toEqual({ kind: "cancelled" });
  expect(
    await review.api.compareLiquibase("b", request, "after shutdown"),
  ).toEqual({ kind: "unavailable" });
});
