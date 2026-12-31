import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { inJavaScratchDirectory, runSingleScanJavaAnalysis } from "../java.ts";
import type { JpaSource } from "../jpaSources.ts";
import { springBeanScanner } from "./scanner.ts";

const position = z
  .string()
  .regex(/^(?:0|[1-9]\d*)$/u)
  .transform(Number)
  .pipe(z.int());
const encoded = z
  .base64()
  .transform((value) => Buffer.from(value, "base64").toString("utf8"));
const label = z
  .string()
  .startsWith("s")
  .transform((item) => item.slice(1))
  .pipe(encoded);
const labels = z
  .string()
  .transform((items) => (items ? items.split(",") : []))
  .pipe(z.array(label));
const bool = z.enum(["true", "false"]).transform((value) => value === "true");
const candidate = z.tuple([
  position,
  position,
  z.enum(["component", "bean"]),
  encoded,
  labels,
  labels,
  bool,
  bool,
  bool,
  z.enum(["type", "qualifier", "name", "alias"]),
]);

export async function scanSpringBeans(
  sources: readonly JpaSource[],
  active: number,
  offset: number,
  signal: AbortSignal,
) {
  return inJavaScratchDirectory(async (directory) => {
    await writeFile(join(directory, "SpringBeanScan.java"), springBeanScanner);
    const manifest = [];
    for (const [index, source] of sources.entries()) {
      signal.throwIfAborted();
      await writeFile(
        join(directory, `${index}.txt`),
        source.content.replace(/^\ufeff/u, ""),
      );
      manifest.push(Buffer.from(source.fileName, "utf8").toString("base64"));
    }
    await writeFile(join(directory, "Sources.txt"), manifest.join("\n"));
    signal.throwIfAborted();
    const output = await runSingleScanJavaAnalysis(
      directory,
      ["--source", "17", "SpringBeanScan.java", String(active), String(offset)],
      signal,
    );
    const [header, ...rows] = output.replace(/\r?\n$/u, "").split(/\r?\n/u);
    const [kind, name, type, qualifiers] = header.split("\t");
    if (kind !== "matches" && kind !== "spel")
      return {
        kind: z
          .enum([
            "syntax",
            "no-injection",
            "unresolved",
            "unsupported",
            "too-many",
          ])
          .parse(kind),
      };
    return {
      kind: "matches",
      ...(kind === "spel"
        ? { reference: encoded.pipe(z.string().min(1)).parse(name) }
        : {
            name: z.string().min(1).parse(name),
            type: encoded.parse(type),
            qualifiers: labels.parse(qualifiers),
          }),
      candidates: rows.map((row) => {
        const [
          sourceIndex,
          offset,
          kind,
          name,
          aliases,
          profiles,
          primary,
          fallback,
          conditional,
          matchedBy,
        ] = candidate.parse(row.split("\t"));
        const source = sources[sourceIndex];
        if (!source || offset >= source.content.replace(/^\ufeff/u, "").length)
          throw Error("Spring Bean の宣言位置を読み取れませんでした。");
        return {
          sourceIndex,
          offset,
          kind,
          name,
          aliases,
          profiles,
          primary,
          fallback,
          conditional,
          matchedBy,
        };
      }),
    } as const;
  });
}
