import { z } from "zod";
import type { MacroStep } from "./editMacroPlayback.ts";

const STORAGE_KEY = "grove.editor.editMacros";
export const MAX_MACRO_NAME_LENGTH = 64;
const MAX_MACROS = 24;
const MAX_MACRO_CHANGES = 64;
const MAX_MACRO_TEXT_LENGTH = 8_192;

const positionSchema = z.object({
  lineDelta: z.int(),
  column: z.int(),
});
const stepSchema = z
  .array(
    z.object({
      start: positionSchema,
      end: positionSchema,
      text: z
        .string()
        .max(MAX_MACRO_TEXT_LENGTH)
        .refine((text) => !text.includes("\r"), "Edit macro text must use LF"),
    }),
  )
  .min(1)
  .max(MAX_MACRO_CHANGES);
const macroSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_MACRO_NAME_LENGTH),
    steps: z.array(stepSchema).min(1).max(MAX_MACRO_CHANGES),
  })
  .refine(
    ({ steps }) => withinMacroLimit(steps),
    "Edit macro recording exceeds its limits",
  );
const librarySchema = z
  .array(macroSchema)
  .max(MAX_MACROS)
  .refine(
    (entries) =>
      new Set(entries.map(({ name }) => name)).size === entries.length,
    "Duplicate edit macro name",
  );

export type EditMacro = z.infer<typeof macroSchema>;

export function withinMacroLimit(steps: readonly MacroStep[]) {
  let changes = 0;
  let textLength = 0;
  for (const step of steps) {
    changes += step.length;
    for (const change of step) textLength += change.text.length;
  }
  return changes <= MAX_MACRO_CHANGES && textLength <= MAX_MACRO_TEXT_LENGTH;
}

export function readEditMacros() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === null) return [];
  return librarySchema.parse(JSON.parse(stored));
}

export function saveEditMacro(macro: EditMacro) {
  const validated = macroSchema.parse(macro);
  const entries = readEditMacros();
  if (entries.some(({ name }) => name === validated.name)) return "duplicate";
  if (entries.length >= MAX_MACROS) return "full";
  const saved = [...entries, validated];
  localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  return saved;
}

export function removeEditMacro(macro: EditMacro) {
  const entries = readEditMacros();
  const current = entries.find(({ name }) => name === macro.name);
  if (JSON.stringify(current) !== JSON.stringify(macro))
    return { entries, removed: false };
  const remaining = entries.filter((entry) => entry !== current);
  if (remaining.length)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(remaining));
  else localStorage.removeItem(STORAGE_KEY);
  return { entries: remaining, removed: true };
}
