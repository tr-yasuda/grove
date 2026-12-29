import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { inJavaScratchDirectory, runJavaAnalysis } from "../java.ts";
import { cdiScanner } from "./scanner.ts";

const position = z.coerce.number().int().nonnegative();
const candidate = z.tuple([
  position,
  position,
  z.enum(["bean", "method", "field"]),
  z.enum(["standard", "discovery", "activation", "discovery-activation"]),
  z.string().min(1),
]);
const qualifier = z.tuple([z.string().min(1), z.base64().optional()]);
const uncertainty = z.enum(["unresolved", "unsupported"]);
const unavailable = z.enum([
  "syntax",
  "jdk",
  "no-injection",
  ...uncertainty.options,
  "too-many",
]);
type Source = { content: string; fileName: string };

export async function scanCdiSources(
  sources: readonly Source[],
  active: number,
  offset: number,
  signal: AbortSignal,
) {
  return inJavaScratchDirectory(async (directory) => {
    await writeFile(join(directory, "CdiScan.java"), cdiScanner);
    const manifest = [];
    for (const [index, source] of sources.entries()) {
      signal.throwIfAborted();
      await writeFile(
        join(directory, index + ".txt"),
        source.content.replace(/^\ufeff/u, ""),
      );
      manifest.push(Buffer.from(source.fileName, "utf8").toString("base64"));
    }
    await writeFile(join(directory, "Sources.txt"), manifest.join("\n"));
    signal.throwIfAborted();
    const output = await runJavaAnalysis(
      directory,
      ["--source", "17", "CdiScan.java", String(active), String(offset)],
      signal,
    );
    const [header, ...rows] = output.trimEnd().split("\n");
    const [kind, name, type, partial, qualifiers] = header.split("\t");
    if (kind !== "matches") return { kind: unavailable.parse(kind) };
    return {
      kind,
      name: z.string().min(1).parse(name),
      type: z.string().min(1).parse(type),
      partial: partial ? z.array(uncertainty).parse(partial.split(",")) : [],
      qualifiers: qualifiers.split(",").map((label) => {
        const [type, encodedValue] = qualifier.parse(label.split(":"));
        return {
          type,
          value:
            encodedValue === undefined
              ? undefined
              : Buffer.from(encodedValue, "base64").toString("utf16le"),
        };
      }),
      candidates: rows.map((row) => {
        const [sourceIndex, offset, kind, reason, name] = candidate.parse(
          row.split("\t"),
        );
        const source = sources[sourceIndex];
        if (!source || offset >= source.content.replace(/^\ufeff/u, "").length)
          throw Error("CDI の宣言位置を読み取れませんでした。");
        return { sourceIndex, offset, kind, reason, name };
      }),
    } as const;
  });
}
