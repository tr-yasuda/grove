import { z } from "zod";
export const MAX_PACKAGE_BYTES = 1024 * 1024;
export const MAX_CATALOG_BYTES = 4 * 1024 * 1024;

function uniqueIds(entries: { id: string }[]) {
  return new Set(entries.map((entry) => entry.id)).size === entries.length;
}
const identifier = z.string().regex(/^[a-z][a-z0-9-]*$/);
const nonemptyText = z.string().trim().min(1);
export const manifest = z
  .strictObject({
    api: z.literal(1),
    id: z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    name: nonemptyText,
    description: nonemptyText,
    permissions: z.array(z.enum(["changes", "session", "document"])),
    commands: z
      .array(z.strictObject({ id: identifier, title: nonemptyText }))
      .refine(uniqueIds),
    source: nonemptyText,
    settings: z
      .array(
        z.strictObject({
          id: identifier.refine((id) => !Object.hasOwn(Object.prototype, id)),
          title: nonemptyText,
          initial: z.string(),
        }),
      )
      .refine(uniqueIds)
      .default([]),
    preview: z.array(identifier).default([]),
  })
  .refine(
    ({ commands, preview, permissions }) =>
      commands.length + preview.length > 0 &&
      (!preview.length || permissions.includes("document")),
  );
export type Plugin = z.output<typeof manifest>;
export type PluginInput = {
  command: string;
  settings: Record<string, string>;
  changes?: { path: string; status: string }[];
  session?: { name: string; state: string };
  document?: string;
};
export type Activate = (input: PluginInput) => string | Promise<string>;
export function isBundled(plugin: Plugin) {
  return plugin.id.startsWith("grove.");
}
export const catalog = z
  .array(
    manifest.refine(
      (plugin) =>
        new TextEncoder().encode(JSON.stringify(plugin)).byteLength <=
        MAX_PACKAGE_BYTES,
      "パッケージを 1 MiB 以下にしてください。",
    ),
  )
  .refine(
    (plugins) =>
      !plugins.some(isBundled) &&
      new Set(plugins.map(({ id, version }) => id + ":" + version)).size ===
        plugins.length,
  );
