import type { editor } from "monaco-editor/editor/editor.api.js";
import { z } from "zod";

const cursorReasons = z
  .array(
    z.object({
      metadata: z.object({
        source: z.literal("cursor"),
        kind: z.string(),
        detailedSource: z.string(),
      }),
    }),
  )
  .min(1);

export function isMacroInput(
  event: editor.IModelContentChangedEvent,
  composing: boolean,
) {
  // Monaco 0.58 does not declare detailedReasons in the public event type.
  // An unrecognized source must not turn existing text into a saved literal.
  const reasons = cursorReasons.safeParse(
    "detailedReasons" in event ? event.detailedReasons : undefined,
  );
  const lengths = event.detailedReasonsChangeLengths;
  if (
    !reasons.success ||
    !Array.isArray(lengths) ||
    reasons.data.length !== lengths.length
  )
    return false;

  let offset = 0;
  for (const [index, { metadata }] of reasons.data.entries()) {
    const length = lengths[index];
    if (
      !length ||
      !Number.isInteger(length) ||
      length < 0 ||
      offset + length > event.changes.length
    )
      return false;
    const changes = event.changes.slice(offset, offset + length);
    offset += length;

    const { kind, detailedSource } = metadata;
    if (composing) {
      if (
        detailedSource !== "keyboard" ||
        (kind !== "type" && kind !== "compositionType")
      )
        return false;
    } else if (kind === "executeCommands") {
      if (detailedSource === "tab") {
        if (changes.some(({ text }) => /[^ \t]/u.test(text))) return false;
      } else if (
        (detailedSource !== "deleteLeft" && detailedSource !== "deleteRight") ||
        changes.some(({ text }) => text.length > 0)
      ) {
        return false;
      }
    } else if (detailedSource === "keyboard" && kind === "type") {
      if (changes.some(({ rangeLength }) => rangeLength > 0)) return false;
    } else if (detailedSource === "keyboard" && kind === "cut") {
      if (changes.some(({ text }) => text.length > 0)) return false;
    } else if (detailedSource !== "keyboard" || kind !== "paste") {
      return false;
    }
  }
  return offset === event.changes.length;
}
