import { shortcuts, type Action } from "./keyboard.ts";

export type ShortcutAlias = { action: Action; binding: string };

type ShortcutPreset = ShortcutAlias & { source: string };

export const shortcutPresets: readonly ShortcutPreset[] = [
  { source: "Eclipse", action: "Commands", binding: "Ctrl+3" },
  {
    source: "NetBeans / Visual Studio",
    action: "Find in worktree",
    binding: "Ctrl+Shift+F",
  },
  { source: "Visual Studio", action: "Search everywhere", binding: "Ctrl+T" },
];

export function primaryShortcutOwner(
  bindings: typeof shortcuts,
  chord: string,
) {
  return (Object.keys(bindings) as Action[]).find(
    (action) => bindings[action] === chord,
  );
}

export function presetShortcutStatus(
  preset: ShortcutAlias,
  bindings: typeof shortcuts,
  aliases: readonly ShortcutAlias[],
) {
  const owner = primaryShortcutOwner(bindings, preset.binding);
  if (owner) {
    return owner === preset.action
      ? { status: "primary" as const }
      : { status: "conflict" as const, action: owner };
  }
  return aliases.some(
    (alias) =>
      alias.action === preset.action && alias.binding === preset.binding,
  )
    ? { status: "added" as const }
    : { status: "available" as const };
}

export function restorePresetAliases(
  saved: unknown,
  bindings: typeof shortcuts,
): ShortcutAlias[] {
  if (!Array.isArray(saved)) return [];
  return shortcutPresets.flatMap(({ action, binding }) => {
    if (primaryShortcutOwner(bindings, binding)) return [];
    const added = saved.some(
      (entry: unknown) =>
        entry !== null &&
        typeof entry === "object" &&
        "action" in entry &&
        entry.action === action &&
        "binding" in entry &&
        entry.binding === binding,
    );
    return added ? [{ action, binding }] : [];
  });
}
