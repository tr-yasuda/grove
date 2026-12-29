import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { withWorktreeLock } from "../git/serialize.ts";
import { inJavaScratchDirectory, runJavaAnalysis } from "./java.ts";
import { jakartaFindScanner } from "./jakartaFindScanner.ts";
import { MAX_JPA_SOURCE_BYTES } from "./jpaDeclarations.ts";
import {
  collectJpaSources,
  javaSourceSnapshotVersion,
  mainJavaRoot,
  type JavaSourceSnapshot,
  type JpaSource,
} from "./jpaSources.ts";

const decoded = z
  .base64()
  .transform((value) => Buffer.from(value, "base64").toString("utf8"));
const position = z
  .string()
  .regex(/^[1-9][0-9]*$/u)
  .transform(Number)
  .pipe(z.int());
const match = z.tuple([
  decoded,
  position,
  decoded,
  z.enum(["by", "parameterName"]),
  decoded,
  z
    .string()
    .regex(/^(?:0|[1-9][0-9]*)$/u)
    .transform(Number)
    .pipe(z.int()),
  position,
]);

async function scanJakartaFind(
  sources: readonly JpaSource[],
  active: number,
  signal: AbortSignal,
) {
  return inJavaScratchDirectory(async (directory) => {
    await writeFile(
      join(directory, "JakartaFindScan.java"),
      jakartaFindScanner,
    );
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
    const output = await runJavaAnalysis(
      directory,
      ["--source", "17", "JakartaFindScan.java", String(active)],
      signal,
    );
    const [header, ...rows] = output.trimEnd().split(/\r?\n/u);
    if (header !== "jakartaFind")
      return {
        kind: z
          .enum([
            "syntax",
            "jakartaFindIncomplete",
            "unresolved",
            "jakartaFindTooMany",
          ])
          .parse(header),
      };
    return {
      kind: header,
      matches: rows.map((row) => {
        const [method, methodLine, parameter, mappedBy, field, index, line] =
          match.parse(row.split("\t"));
        const { path, version } = sources[index];
        return {
          method,
          methodLine,
          parameter,
          mappedBy,
          field,
          path,
          line,
          version,
        };
      }),
    } as const;
  });
}

export async function searchJakartaFind(
  cwd: string,
  { path, source }: { path: string; source: string },
  signal: AbortSignal,
  verifyOwnership: () => Promise<void>,
) {
  const directory = mainJavaRoot(path);
  if (!directory) return { kind: "jakartaFindOutsideRoot" } as const;
  if (Buffer.byteLength(source) > MAX_JPA_SOURCE_BYTES)
    return { kind: "tooLarge" } as const;
  const snapshot = await withWorktreeLock(cwd, async () => {
    signal.throwIfAborted();
    await verifyOwnership();
    return collectJpaSources(
      cwd,
      { path, source, directory, mainJavaOnly: true },
      "java",
      signal,
    );
  });
  if (snapshot.kind !== "sources")
    return {
      kind:
        snapshot.kind === "projectTooLarge"
          ? "jakartaFindTooLarge"
          : snapshot.kind,
    } as const;
  if (snapshot.skipped) return { kind: "jakartaFindIncomplete" } as const;
  const { sources } = snapshot;
  const result = await scanJakartaFind(
    sources,
    sources.findIndex((file) => file.path === path),
    signal,
  );
  if (result.kind !== "jakartaFind") return result;
  const javaSnapshot: JavaSourceSnapshot = {
    path,
    directory,
    version: javaSourceSnapshotVersion(sources),
    purpose: "jakartaFind",
  };
  return { ...result, snapshot: javaSnapshot };
}
