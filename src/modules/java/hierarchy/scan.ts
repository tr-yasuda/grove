import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  inJavaScratchDirectory,
  JavaAnalysisOutputLimit,
  JavaAnalysisTimeout,
  JavaUnavailable,
  runJavaAnalysis,
} from "../java.ts";
import type { JpaSource } from "../jpaSources.ts";
import { javaHierarchyScanner } from "./scanner.ts";

export async function runHierarchyScan(
  sources: readonly JpaSource[],
  active: number,
  offset: number,
  signal: AbortSignal,
  mode: "type" | "method",
) {
  try {
    return await inJavaScratchDirectory(async (directory) => {
      await writeFile(
        join(directory, "JavaHierarchyScan.java"),
        javaHierarchyScanner,
      );
      const manifest = [];
      for (const [sourceIndex, source] of sources.entries()) {
        signal.throwIfAborted();
        await writeFile(
          join(directory, `${sourceIndex}.txt`),
          source.content.replace(/^\ufeff/u, ""),
        );
        manifest.push(Buffer.from(source.fileName, "utf8").toString("base64"));
      }
      await writeFile(join(directory, "Sources.txt"), manifest.join("\n"));
      signal.throwIfAborted();
      return await runJavaAnalysis(
        directory,
        [
          "--source",
          "17",
          "JavaHierarchyScan.java",
          String(active),
          String(offset),
          mode,
        ],
        signal,
      );
    });
  } catch (error) {
    if (error instanceof JavaUnavailable) return { kind: "jdk" } as const;
    if (error instanceof JavaAnalysisTimeout)
      return { kind: "timeout" } as const;
    if (error instanceof JavaAnalysisOutputLimit)
      return { kind: "outputLimit" } as const;
    throw error;
  }
}
