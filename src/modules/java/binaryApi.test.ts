import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, vi } from "vitest";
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

test("返却前の版照合で中断したクラス表示は成功を返さない", async () => {
  const checking = deferred<void>();
  const allowRead = deferred<void>();
  vi.mocked(verifyJavaBinary).mockImplementation(async () => {
    checking.resolve();
    await allowRead.promise;
  });
  const binary = javaBinaryApi((_session, read) => read("checkout"));
  const requestId = randomUUID();
  const result = binary.api.javaBinaryView(
    "session",
    "Sample.class",
    { mode: "bytecode" },
    requestId,
  );
  const canceled = assert.rejects(result, { name: "AbortError" });
  await checking.promise;
  binary.api.cancelJavaBinaryView("session", requestId);
  allowRead.resolve();
  await canceled;
  await binary.shutdown();
});
