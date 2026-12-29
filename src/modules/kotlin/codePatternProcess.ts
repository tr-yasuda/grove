import { constants } from "node:fs";
import {
  access,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  KOTLIN_PATTERN_MAX_QUERY_BYTES,
  KOTLIN_PATTERN_MAX_SOURCE_BYTES,
  readKotlinPatternResult,
  type KotlinPatternResult,
} from "./codePatternContract.ts";
import { kotlinCodePatternParser } from "./codePatternParser.ts";
import { kotlinToolPath, runKotlinTool } from "./toolProcess.ts";

async function compilerLibrary() {
  for (const directory of kotlinToolPath()) {
    const executable = join(directory, "kotlinc");
    try {
      await access(executable, constants.X_OK);
    } catch {
      continue;
    }
    const library = join(dirname(await realpath(executable)), "..", "lib");
    await access(join(library, "kotlin-compiler.jar"), constants.R_OK);
    return library;
  }
}

export async function inspectKotlinCodePattern(
  text: string,
  expression: string,
  signal: AbortSignal,
  temporaryRoot = tmpdir(),
): Promise<KotlinPatternResult> {
  if (
    Buffer.byteLength(text, "utf8") > KOTLIN_PATTERN_MAX_SOURCE_BYTES ||
    Buffer.byteLength(expression, "utf8") > KOTLIN_PATTERN_MAX_QUERY_BYTES
  )
    return { kind: "inputLimit" };
  if (signal.aborted) return { kind: "cancelled" };
  const library = await compilerLibrary().catch(() => undefined);
  if (!library) return { kind: "unavailable" };
  const directory = await mkdtemp(join(temporaryRoot, "grove-kotlin-pattern-"));
  try {
    // A relative classpath also works when the installation or TMPDIR contains a colon.
    await symlink(library, join(directory, "compiler"), "dir");
    await writeFile(
      join(directory, "GroveKotlinPattern.java"),
      kotlinCodePatternParser,
      { mode: 0o600, signal },
    );
    const sourceBytes = Buffer.from(text, "utf8");
    const patternBytes = Buffer.from(expression, "utf8");
    const lengths = Buffer.alloc(8);
    lengths.writeUInt32BE(sourceBytes.length, 0);
    lengths.writeUInt32BE(patternBytes.length, 4);
    const result = await runKotlinTool(
      "java",
      [
        "-Xmx512m",
        "-Dfile.encoding=UTF-8",
        "-Djava.awt.headless=true",
        "-cp",
        "compiler/kotlin-compiler.jar",
        "GroveKotlinPattern.java",
      ],
      directory,
      signal,
      Buffer.concat([lengths, sourceBytes, patternBytes]),
    );
    return result.kind !== "exited"
      ? result
      : result.code === 0
        ? readKotlinPatternResult(result.output, text.length)
        : { kind: "failed" };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
