import { expect, test, vi } from "vitest";
import { deferred } from "../../../test/deferred.ts";
import { JavaCodePatternChecks } from "./javaCodePatternChecks.ts";
import type { JavaCodePatternResult } from "./javaCodePatternContract.ts";

const query = { text: "class Example {}", pattern: "demo()" };

test("取り消した JVM が終了するまで次を開始せず、別 ID では中止できない", async () => {
  const running = deferred<JavaCodePatternResult>();
  const parse = vi
    .fn()
    .mockReturnValueOnce(running.promise)
    .mockRejectedValueOnce(Error("JVM stopped"));
  const checks = new JavaCodePatternChecks(parse);
  const result = checks.api.javaCodePattern("first", "Example.java", query);
  const signal: unknown = parse.mock.calls[0][2];
  expect(signal).toBeInstanceOf(AbortSignal);
  checks.api.cancelJavaCodePattern("other");
  expect(signal).toHaveProperty("aborted", false);
  checks.api.cancelJavaCodePattern("first");
  expect(signal).toHaveProperty("aborted", true);
  expect(
    await checks.api.javaCodePattern("next", "Example.java", query),
  ).toEqual({ kind: "busy" });
  expect(parse).toHaveBeenCalledTimes(1);
  running.resolve({ kind: "matches", matches: [], limited: false });
  expect(await result).toEqual({ kind: "cancelled" });
  const nextResult = checks.api.javaCodePattern("next", "Example.java", query);
  const shutdown = checks.shutdown();
  expect(parse.mock.calls[1][2]).toHaveProperty("aborted", true);
  expect(
    await checks.api.javaCodePattern("later", "Example.java", query),
  ).toEqual({ kind: "cancelled" });
  expect(await nextResult).toEqual({ kind: "cancelled" });
  await shutdown;
});

test("解析に失敗した実行枠を開放し、後続の結果を受け取れる", async () => {
  const failure = Error("解析失敗");
  const parse = vi
    .fn()
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ kind: "pattern-syntax" });
  const checks = new JavaCodePatternChecks(parse);
  await expect(
    checks.api.javaCodePattern("first", "Example.java", query),
  ).rejects.toBe(failure);
  expect(
    await checks.api.javaCodePattern("next", "Example.java", query),
  ).toEqual({ kind: "pattern-syntax" });
  await checks.shutdown();
});
