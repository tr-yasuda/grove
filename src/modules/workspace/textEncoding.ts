import { z } from "zod";
import { utf8 } from "../git/validation.ts";

export const worktreeTextEncoding = z.enum(["utf-16", "shift_jis"]);
export type WorktreeTextEncoding = z.infer<typeof worktreeTextEncoding>;

export function decodeEditorUtf8(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return utf8(bytes);
  } catch {
    return undefined;
  }
}

function utf16ByteOrder(bytes: Uint8Array) {
  const [first, second] = bytes;
  if (first === 0xff && second === 0xfe) return "utf-16le";
  if (first === 0xfe && second === 0xff) return "utf-16be";
}

export function decodeWorktreeText(
  bytes: Uint8Array,
  encoding: WorktreeTextEncoding,
): string | undefined {
  const label = encoding === "utf-16" ? utf16ByteOrder(bytes) : encoding;
  if (!label) return undefined;
  const decoder = new TextDecoder(label, { fatal: true });
  try {
    const text = decoder.decode(bytes);
    return /(?=[^\t\r\n])\p{Cc}/u.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}
