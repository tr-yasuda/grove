import { commandResults } from "./commands.ts";
import { isBundled } from "./sdk/manifest.ts";
import { markdown } from "./bundled.ts";
import { useEffect, useMemo, useState } from "react";
import { registry, type Installed, enabled, install } from "./installation.ts";
import { loadRegistry, saveRegistry } from "./storage.ts";

const empty: Installed[] = [];
type Snapshot = { raw: string | null; entries: Installed[] };
export function usePlugins(repo?: string) {
  const [snapshot, update] = useState<Snapshot | null>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void loadRegistry().then(
      ({ raw, entries }) => {
        if (!active) return;
        const bundled =
          entries.find((entry) => entry.plugin.id === markdown.id) ??
          install(markdown);
        update({
          raw,
          entries: [
            { ...bundled, plugin: markdown, previous: undefined },
            ...entries.filter(({ plugin }) => !isBundled(plugin)),
          ],
        });
      },
      () => {
        if (active) update(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  const entries = snapshot?.entries ?? empty;
  async function save(next: Installed[]) {
    if (!snapshot || saving) throw Error("Plugin registry unavailable");
    const raw = JSON.stringify(registry.parse(next));
    setSaving(true);
    try {
      await saveRegistry(snapshot.raw, raw);
      update({ raw, entries: next });
    } finally {
      setSaving(false);
    }
  }
  const extensions = useMemo(
    () => entries.filter((entry) => enabled(entry, repo)),
    [entries, repo],
  );
  const actions = useMemo(
    () =>
      entries.flatMap((entry, index) =>
        enabled(entry, repo) ? commandResults(entry, index) : [],
      ),
    [entries, repo],
  );
  return {
    entries,
    save,
    actions,
    extensions,
    unreadable: snapshot === null,
    loading: snapshot === undefined,
    saving,
  };
}
