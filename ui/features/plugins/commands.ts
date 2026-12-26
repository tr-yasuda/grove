import type { Installed } from "./installation.ts";
import { MAX_PACKAGE_BYTES } from "./sdk/manifest.ts";

function shorten(text: string, limit: number) {
  if (text.length <= limit) return text;
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export function commandResults(entry: Installed, index: number) {
  const { name, id, commands } = entry.plugin;
  if (!commands.length) return [];
  // The search worker copies these two fields for each command. Bound the
  // repeated UTF-16 text to one package's byte budget.
  const units = Math.floor(
    MAX_PACKAGE_BYTES / Uint16Array.BYTES_PER_ELEMENT / commands.length,
  );
  const half = Math.floor(units / 2);
  const pluginName = shorten(name, Math.max(half, units - id.length));
  const idLimit = units - pluginName.length;
  const prefix = Math.floor(idLimit / 2);
  const pluginId =
    id.length <= idLimit
      ? id
      : id.slice(0, prefix) +
        "…" +
        id.slice(id.length - (idLimit - prefix - 1));
  const titles = new Set<string>();
  const repeated = new Set<string>();
  for (const { title } of commands) {
    if (titles.has(title)) repeated.add(title);
    titles.add(title);
  }
  return commands.map((command) => ({
    entry,
    command,
    id: index + "." + command.id,
    label:
      pluginName +
      " · " +
      command.title +
      " (" +
      pluginId +
      (repeated.has(command.title) ? "." + command.id : "") +
      ")",
  }));
}
