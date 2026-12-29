import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { inJavaScratchDirectory, runJavaAnalysis } from "./java.ts";
import { jpaSourceScanner } from "./jpaSourceScanner.ts";
import type { JpaSource } from "./jpaSources.ts";

export const javaAnalysisText = z
  .base64()
  .transform((value) => Buffer.from(value, "base64").toString("utf8"));

export const javaAnalysisLine = z
  .string()
  .regex(/^[1-9][0-9]*$/u)
  .transform(Number)
  .pipe(z.int());

export const javaAnalysisSourceIndex = z
  .string()
  .regex(/^(?:0|[1-9][0-9]*)$/u)
  .transform(Number)
  .pipe(z.int());

export async function analyzeJpaJavaSources(
  sources: readonly JpaSource[],
  active: number,
  mode: "find" | "hql",
  signal: AbortSignal,
) {
  return inJavaScratchDirectory(async (directory) => {
    await writeFile(join(directory, "JpaSourceScan.java"), jpaSourceScanner);
    const manifest = [];
    for (const [index, { content, fileName }] of sources.entries()) {
      signal.throwIfAborted();
      await writeFile(
        join(directory, `${index}.txt`),
        content.replace(/^\ufeff/u, ""),
      );
      manifest.push(Buffer.from(fileName, "utf8").toString("base64"));
    }
    await writeFile(join(directory, "Sources.txt"), manifest.join("\n"));
    signal.throwIfAborted();
    return runJavaAnalysis(
      directory,
      ["--source", "17", "JpaSourceScan.java", String(active), mode],
      signal,
    );
  });
}
