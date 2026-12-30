import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { inJavaScratchDirectory, runJavaAnalysis } from "../java.ts";
import type { JpaSource } from "../jpaSources.ts";
import { faceletsBeanScanner } from "./beanScanner.ts";
import type { FaceletsValue } from "./document.ts";

const position = z.coerce.number().int().nonnegative();
const rowSchema = z.tuple([
  position,
  position,
  z.coerce.number().int().positive(),
  z.enum(["bean", "getter", "setter"]),
  z.string().min(1),
  z.string().min(1),
]);
const unavailable = z.enum(["jdk", "incomplete", "tooManyDeclarations"]);

export async function scanFaceletsBeans(
  sources: readonly JpaSource[],
  references: readonly FaceletsValue[],
  signal: AbortSignal,
) {
  if (!sources.length) return { kind: "declarations", beans: [] } as const;
  return inJavaScratchDirectory(async (directory) => {
    await writeFile(join(directory, "FaceletsScan.java"), faceletsBeanScanner);
    const manifest: string[] = [];
    const contents = sources.map(({ content }) =>
      content.replace(/^\ufeff/u, ""),
    );
    for (const [index, source] of sources.entries()) {
      signal.throwIfAborted();
      await writeFile(join(directory, index + ".txt"), contents[index]);
      manifest.push(Buffer.from(source.fileName, "utf8").toString("base64"));
    }
    await writeFile(join(directory, "Sources.txt"), manifest.join("\n"));
    await writeFile(
      join(directory, "Properties.txt"),
      [
        ...new Set(
          references.map(({ bean, property }) => `${bean}\t${property}`),
        ),
      ].join("\n"),
    );
    const output = await runJavaAnalysis(
      directory,
      ["--source", "17", "FaceletsScan.java"],
      signal,
    );
    const [header, ...rows] = output.trimEnd().split("\n");
    if (header !== "declarations") return { kind: unavailable.parse(header) };
    type Position = { line: number; column: number };
    type Method = Position & {
      name: string;
      property: string;
      kind: "getter" | "setter";
    };
    const beans: (Position & {
      source: JpaSource;
      name: string;
      bean: string;
      methods: Method[];
    })[] = [];
    for (const row of rows) {
      const [index, line, column, kind, name, property] = rowSchema.parse(
        row.split("\t"),
      );
      if (!sources[index] || line === 0)
        throw Error("Facelets の宣言位置を読み取れませんでした。");
      if (kind === "bean") {
        beans.push({
          source: sources[index],
          line,
          column,
          name,
          bean: property,
          methods: [],
        });
      } else {
        const owner = beans.at(-1);
        if (owner?.source !== sources[index])
          throw Error("Facelets のメソッドの宣言元を読み取れませんでした。");
        owner.methods.push({ name, property, kind, line, column });
      }
    }
    return { kind: "declarations", beans } as const;
  });
}
