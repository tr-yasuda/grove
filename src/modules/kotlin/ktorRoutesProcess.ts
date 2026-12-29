import { tmpdir } from "node:os";
import { readKtorRoutes, type KtorRoutesResult } from "./ktorRoutesContract.ts";
import { ktorRoutesParser } from "./ktorRoutesParser.ts";
import { runKotlinPsi } from "./psiProcess.ts";
import { KOTLIN_PSI_MAX_SOURCE_BYTES } from "./psiSource.ts";

export async function inspectKtorRoutes(
  text: string,
  signal: AbortSignal,
  temporaryRoot = tmpdir(),
): Promise<KtorRoutesResult> {
  if (Buffer.byteLength(text, "utf8") > KOTLIN_PSI_MAX_SOURCE_BYTES)
    return { kind: "inputLimit" };
  const source = Buffer.from(text, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(source.length);
  const result = await runKotlinPsi(
    {
      className: "GroveKtorRoutes",
      temporaryPrefix: "grove-ktor-routes-",
      source: ktorRoutesParser,
    },
    Buffer.concat([length, source]),
    signal,
    temporaryRoot,
  );
  if (result.kind !== "exited") return result;
  if (result.code !== 0) return { kind: "failed" };
  return readKtorRoutes(result.output, text.length);
}
