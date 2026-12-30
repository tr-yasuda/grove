import { useMemo, useState } from "react";
import { readPreference } from "../../shared/preferenceStorage.ts";
import { restoreBindings, type shortcuts } from "./keyboard.ts";
import { restorePresetAliases, type ShortcutAlias } from "./keyPresets.ts";

const STORAGE_KEY = "bindings";

export function useKeyboardSettings() {
  const [settings, setSettings] = useState(() => {
    const saved = readPreference(STORAGE_KEY);
    const stored = saved && typeof saved === "object" ? saved : null;
    const bindings = restoreBindings(stored);
    const presetAliases = restorePresetAliases(
      stored && "presetAliases" in stored ? stored.presetAliases : null,
      bindings,
    );
    return { bindings, presetAliases };
  });

  function saveKeyboardSettings(
    bindings: typeof shortcuts,
    presetAliases: readonly ShortcutAlias[] = settings.presetAliases,
  ) {
    const validatedAliases = restorePresetAliases(presetAliases, bindings);
    if (validatedAliases.length !== presetAliases.length) return false;
    try {
      const saved = validatedAliases.length
        ? { ...bindings, presetAliases: validatedAliases }
        : bindings;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      return false;
    }
    setSettings({ bindings, presetAliases: validatedAliases });
    return true;
  }

  const paletteBindings = useMemo(() => {
    const labels = { ...settings.bindings };
    for (const { action, binding } of settings.presetAliases) {
      labels[action] = [labels[action], binding].filter(Boolean).join(" / ");
    }
    return labels;
  }, [settings]);
  return { ...settings, paletteBindings, saveKeyboardSettings };
}
