import { z } from "zod";
import { textMateScopeName, textMateSuffix } from "./protocol.ts";

const key = "grove.textMateBundle";
const storedSettings = z.strictObject({
  enabled: z.boolean(),
  bundle: z.strictObject({
    name: z.string().min(1).max(255),
    grammars: z
      .array(
        z.strictObject({
          name: z.string().min(1).max(255),
          source: z
            .string()
            .min(1)
            .max(512 * 1024),
        }),
      )
      .min(1)
      .max(32),
  }),
  bindings: z
    .array(
      z.strictObject({
        suffix: z.string().regex(textMateSuffix),
        scope: z.string().regex(textMateScopeName),
      }),
    )
    .min(1),
});
export type TextMateSettingsValue = z.infer<typeof storedSettings>;
const listeners = new Set<() => void>();
let previous: string | null;
let settings: TextMateSettingsValue | undefined;

export function subscribeTextMate(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readTextMateSettings() {
  try {
    const stored = localStorage.getItem(key);
    if (stored !== previous) {
      settings = stored ? storedSettings.parse(JSON.parse(stored)) : undefined;
      previous = stored;
    }
    return settings;
  } catch {
    return undefined;
  }
}

export function saveTextMateSettings(value?: TextMateSettingsValue) {
  if (value) localStorage.setItem(key, JSON.stringify(value));
  else localStorage.removeItem(key);
  for (const listener of listeners) listener();
}
