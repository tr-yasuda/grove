import { afterEach, expect, test, vi } from "vitest";
import * as javaRuntime from "../java.ts";
import { scanJavaHierarchy } from "./parse.ts";

const sources = [
  {
    path: "src/main/java/Payment.java",
    fileName: "Payment.java",
    content: "interface Payment {}\n",
    version: "a".repeat(64),
  },
];

afterEach(() => vi.restoreAllMocks());

test.each([
  [new javaRuntime.JavaUnavailable(), "jdk"],
  [new javaRuntime.JavaAnalysisOutputLimit(), "outputLimit"],
  [new javaRuntime.JavaAnalysisTimeout(), "timeout"],
])(
  "JVM の終了条件を %s として型階層の呼び出し元へ返す",
  async (reason, kind) => {
    vi.spyOn(javaRuntime, "runJavaAnalysis").mockRejectedValueOnce(reason);
    const result = await scanJavaHierarchy(
      sources,
      0,
      10,
      new AbortController().signal,
    );
    expect(result).toEqual({ kind });
  },
);

test("ヘルパーの出力にない宣言を型階層の移動先として返さない", async () => {
  vi.spyOn(javaRuntime, "runJavaAnalysis").mockResolvedValueOnce(
    "hierarchy\t0\tfalse\ntype\t0\t1\t1\tINTERFACE\tUGF5bWVudA==\nlink\t0\textends\t1\n",
  );
  await expect(
    scanJavaHierarchy(sources, 0, 10, new AbortController().signal),
  ).rejects.toThrow("型階層の宣言を特定できませんでした。");
});
