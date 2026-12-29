import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { javaBinaryApi } from "./binaryApi.ts";
import { verifyJavaBinary } from "./binaryView.ts";

vi.mock("./binaryView.ts", () => ({
  readJavaBinary: vi.fn().mockResolvedValue({}),
  viewJavaBinary: vi
    .fn()
    .mockResolvedValue({ mode: "bytecode", text: "compiled" }),
  verifyJavaBinary: vi.fn(),
}));

test("古い読込の中断や後始末が新しい表示を取り消さず、終了後は受付を閉じる", async () => {
  const firstRead = deferred<void>();
  const allowFirstRead = deferred<void>();
  const lastVerification = deferred<void>();
  const allowLastVerification = deferred<void>();
  let first = true;
  const recentSignals: AbortSignal[] = [];
  vi.mocked(verifyJavaBinary).mockImplementation(async () => {
    lastVerification.resolve();
    await allowLastVerification.promise;
  });
  const binary = javaBinaryApi(async (_session, read, signal) => {
    if (first) {
      first = false;
      firstRead.resolve();
      await allowFirstRead.promise;
    } else recentSignals.push(signal);
    return read("checkout");
  });

  const firstId = randomUUID();
  const lastId = randomUUID();
  const firstResult = binary.api.javaBinaryView(
    "session",
    "First.class",
    { mode: "bytecode" },
    firstId,
  );
  const firstCanceled = assert.rejects(firstResult, { name: "AbortError" });
  await firstRead.promise;

  const lastResult = binary.api.javaBinaryView(
    "session",
    "Last.class",
    { mode: "bytecode" },
    lastId,
  );
  const lastCanceled = assert.rejects(lastResult, { name: "AbortError" });
  await lastVerification.promise;
  binary.api.cancelJavaBinaryView("session", firstId);
  allowFirstRead.resolve();
  await firstCanceled;

  expect(recentSignals[0]?.aborted).toBe(false);
  binary.api.cancelJavaBinaryView("session", lastId);
  allowLastVerification.resolve();
  await lastCanceled;
  await binary.shutdown();
  await expect(
    binary.api.javaBinaryView("session", "Later.class", { mode: "bytecode" }),
  ).rejects.toThrow(/shut down/u);
});
