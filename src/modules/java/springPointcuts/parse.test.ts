import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as javaRuntime from "../java.ts";
import { scanSpringPointcuts } from "./parse.ts";

const sources = [
  {
    path: "src/main/java/Audit.java",
    fileName: "Audit.java",
    content: "class Audit {}\n",
    version: "a".repeat(64),
  },
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test.each([
  [new javaRuntime.JavaUnavailable(), "jdk"],
  [new javaRuntime.JavaAnalysisOutputLimit(), "outputLimit"],
  [new javaRuntime.JavaAnalysisTimeout(), "timeout"],
])("JDK の解析を続けられない理由を %s で区別する", async (reason, kind) => {
  vi.spyOn(javaRuntime, "runJavaSourceAnalysis").mockRejectedValueOnce(reason);
  await expect(
    scanSpringPointcuts(sources, 0, 10, new AbortController().signal),
  ).resolves.toEqual({ kind });
});

test.skipIf(process.platform === "win32")(
  "PATH の Java にコンパイラーがなければ JDK の案内を返す",
  () =>
    javaRuntime.inJavaScratchDirectory(async (directory) => {
      await writeFile(
        join(directory, "java"),
        `#!${process.execPath}\nprocess.exitCode = 1;\n`,
        { mode: 0o700 },
      );
      vi.stubEnv("PATH", directory);
      await expect(
        scanSpringPointcuts(sources, 0, 10, new AbortController().signal),
      ).resolves.toEqual({ kind: "jdk" });
    }),
);
