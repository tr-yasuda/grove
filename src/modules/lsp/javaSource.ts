import { z } from "zod";
import {
  LANGUAGE_SERVER_BUFFER_BYTES,
  type JavaSourceResult,
  type Range,
} from "./contracts.ts";
import { alignedRange } from "./responses.ts";

const initializeCapabilities = z.object({
  capabilities: z.object({
    workspace: z.object({
      textDocumentContent: z.object({ schemes: z.array(z.string()) }),
    }),
  }),
});
const standardContent = z.object({ text: z.string() });

export function classSourceMethod(initializeReply: unknown) {
  const result = initializeCapabilities.safeParse(initializeReply);
  return result.data?.capabilities.workspace.textDocumentContent.schemes.includes(
    "jdt",
  )
    ? "workspace/textDocumentContent"
    : "java/classFileContents";
}

export type ClassSourceMethod = ReturnType<typeof classSourceMethod>;

const jdtContents = /^jdt:\/\/contents\/([^?#\s]+)\?[^#\s]+$/u;

export function jdtContentsLabel(uri: string) {
  const match = jdtContents.exec(uri);
  if (!match || match[0] !== uri) return;
  const path = match[1];
  try {
    const parts = path.split("/").map(decodeURIComponent);
    if (
      parts.some(
        (part) =>
          !part || part === "." || part === ".." || /[/\\\p{C}]/u.test(part),
      )
    )
      return;
    return parts.join("/");
  } catch {
    return;
  }
}

export function classSource(
  method: ClassSourceMethod,
  value: unknown,
  range?: Range,
): JavaSourceResult {
  if (method === "workspace/textDocumentContent")
    value = standardContent.safeParse(value).data?.text;
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.includes("\0") ||
    /\p{Surrogate}/u.test(value)
  )
    return { kind: "failed" };
  if (Buffer.byteLength(value) > LANGUAGE_SERVER_BUFFER_BYTES)
    return { kind: "limit" };
  if (!range) return { kind: "source", text: value };
  const lines = value.split(/\r\n|\n|\r/);
  const aligned = alignedRange(lines, range);
  return aligned
    ? { kind: "source", text: value, range: aligned }
    : { kind: "failed" };
}
