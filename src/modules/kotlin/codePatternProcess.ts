import { tmpdir } from "node:os";
import {
  KOTLIN_PATTERN_MAX_QUERY_BYTES,
  readKotlinPatternResult,
  type KotlinPatternResult,
} from "./codePatternContract.ts";
import { kotlinCodePatternParser } from "./codePatternParser.ts";
import { runKotlinPsi } from "./psiProcess.ts";
import { KOTLIN_PSI_MAX_SOURCE_BYTES } from "./psiSource.ts";

export async function inspectKotlinCodePattern(
  text: string,
  expression: string,
  signal: AbortSignal,
  temporaryRoot = tmpdir(),
): Promise<KotlinPatternResult> {
  if (
    Buffer.byteLength(text, "utf8") > KOTLIN_PSI_MAX_SOURCE_BYTES ||
    Buffer.byteLength(expression, "utf8") > KOTLIN_PATTERN_MAX_QUERY_BYTES
  )
    return { kind: "inputLimit" };

  const sourceBytes = Buffer.from(text, "utf8");
  const patternBytes = Buffer.from(expression, "utf8");
  const lengths = Buffer.alloc(8);
  lengths.writeUInt32BE(sourceBytes.length, 0);
  lengths.writeUInt32BE(patternBytes.length, 4);
  const result = await runKotlinPsi(
    {
      className: "GroveKotlinPattern",
      temporaryPrefix: "grove-kotlin-pattern-",
      source: kotlinCodePatternParser,
    },
    Buffer.concat([lengths, sourceBytes, patternBytes]),
    signal,
    temporaryRoot,
  );
  if (result.kind !== "exited") return result;
  if (result.code !== 0) return { kind: "failed" };
  return readKotlinPatternResult(result.output, text.length);
}
