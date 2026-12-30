import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  inJavaScratchDirectory,
  JavaAnalysisOutputLimit,
  JavaAnalysisTimeout,
  JavaUnavailable,
  runJavaSourceAnalysis,
} from "../java.ts";
import type { JpaSource } from "../jpaSources.ts";
import { springPointcutScanner } from "./scanner.ts";

const offset = z.string().regex(/^\d+$/u).transform(Number).pipe(z.int());
const encoded = z
  .base64()
  .transform((v) => Buffer.from(v, "base64").toString("utf8"));
const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const expression = z.tuple([
  z.literal("expression"),
  offset,
  encoded,
  encoded,
  flag,
]);
const declaration = z.tuple([
  offset,
  offset,
  encoded,
  encoded,
  flag,
  flag,
  flag,
]);

export async function scanSpringPointcuts(
  sources: readonly JpaSource[],
  active: number,
  cursor: number,
  signal: AbortSignal,
) {
  try {
    return await inJavaScratchDirectory(async (directory) => {
      await writeFile(
        join(directory, "SpringPointcutScan.java"),
        springPointcutScanner,
      );
      const names = [];
      for (const [index, source] of sources.entries()) {
        signal.throwIfAborted();
        await writeFile(
          join(directory, `${index}.txt`),
          source.content.replace(/^\ufeff/u, ""),
        );
        names.push(Buffer.from(source.fileName).toString("base64"));
      }
      await writeFile(join(directory, "Sources.txt"), names.join("\n"));
      const output = await runJavaSourceAnalysis(
        directory,
        ["SpringPointcutScan.java", String(active), String(cursor)],
        signal,
      );
      const [header, ...rows] = output.replace(/\r?\n$/u, "").split(/\r?\n/u);
      if (!rows.length && !header.startsWith("expression\t"))
        return {
          kind: z.enum(["syntax", "noReference", "unresolved"]).parse(header),
        };
      const [, selected, value, owner, annotationVerified] = expression.parse(
        header.split("\t"),
      );
      return {
        kind: "expression" as const,
        selected,
        value,
        owner,
        annotationVerified,
        declarations: rows.map((row) => {
          const [
            sourceIndex,
            start,
            owner,
            name,
            accessible,
            eligible,
            annotationVerified,
          ] = declaration.parse(row.split("\t"));
          return {
            sourceIndex,
            start,
            owner,
            name,
            accessible,
            eligible,
            annotationVerified,
          };
        }),
      };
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
