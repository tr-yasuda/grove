import { z } from "zod";
import { manifest, type Plugin } from "./sdk/manifest.ts";

const installed = z
  .strictObject({
    plugin: manifest,
    enabled: z.boolean(),
    projects: z.record(z.string(), z.boolean()),
    settings: z.record(z.string(), z.string()),
    previous: manifest.optional(),
  })
  .refine((entry) => !entry.previous || entry.previous.id === entry.plugin.id);
export type Installed = z.output<typeof installed>;
export const registry = z
  .array(installed)
  .refine(
    (entries) =>
      new Set(entries.map((entry) => entry.plugin.id)).size === entries.length,
  );
export function install(plugin: Plugin, old?: Installed): Installed {
  if (old && JSON.stringify(plugin) === JSON.stringify(old.plugin)) return old;
  return {
    plugin,
    enabled: old?.enabled ?? true,
    projects: old?.projects ?? {},
    settings: old?.settings ?? {},
    previous: old?.plugin,
  };
}
export function enabled(entry: Installed, repo?: string) {
  return repo && Object.hasOwn(entry.projects, repo)
    ? entry.projects[repo]
    : entry.enabled;
}
export function toggle(entry: Installed, repo?: string): Installed {
  if (!repo) return { ...entry, enabled: !entry.enabled, projects: {} };
  return {
    ...entry,
    projects: { ...entry.projects, [repo]: !enabled(entry, repo) },
  };
}
