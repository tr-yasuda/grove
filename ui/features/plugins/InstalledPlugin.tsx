import { tr } from "../../shared/ja.ts";
import { isBundled, type Plugin } from "./sdk/manifest.ts";
import { enabled, toggle, type Installed } from "./installation.ts";
import { PluginInfo } from "./PluginInfo.tsx";
export function InstalledPlugin({
  entry,
  repo,
  saveEntry,
  uninstall,
  restore,
}: {
  entry: Installed;
  repo?: string;
  saveEntry: (entry: Installed) => void;
  uninstall: (id: string) => void;
  restore: (plugin: Plugin) => void;
}) {
  const { plugin, previous } = entry;
  const active = enabled(entry, repo);
  return (
    <article className="border-0 border-t border-solid border-grove-line">
      <PluginInfo plugin={plugin} />
      <p className="text-grove-green!">
        {active ? tr("有効", "Enabled") : tr("無効", "Disabled")}
      </p>
      <div className="flex flex-wrap gap-1 [&_button]:bg-grove-line">
        <button type="button" onClick={() => saveEntry(toggle(entry))}>
          {entry.enabled
            ? tr("全体で無効化", "Disable globally")
            : tr("全体で有効化", "Enable globally")}
        </button>
        {repo && (
          <button
            type="button"
            title={repo}
            onClick={() => saveEntry(toggle(entry, repo))}
          >
            {active
              ? tr("このプロジェクトで無効化", "Disable for project")
              : tr("このプロジェクトで有効化", "Enable for project")}
          </button>
        )}
        {previous && (
          <button type="button" onClick={() => restore(previous)}>
            {tr(previous.version + " に戻す", "Restore " + previous.version)}
          </button>
        )}
        {!isBundled(plugin) && (
          <button
            type="button"
            onClick={() => {
              if (
                confirm(
                  tr(
                    "このプラグインと設定、旧版を削除しますか？",
                    "Remove plugin, settings and previous version?",
                  ),
                )
              )
                uninstall(plugin.id);
            }}
          >
            {tr("アンインストール", "Uninstall")}
          </button>
        )}
      </div>
      {plugin.settings.length > 0 && (
        <form
          key={plugin.version}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            saveEntry({
              ...entry,
              settings: {
                ...entry.settings,
                ...Object.fromEntries(
                  plugin.settings.map(({ id }) => [id, String(data.get(id))]),
                ),
              },
            });
          }}
        >
          {plugin.settings.map(({ id, title, initial }) => (
            <label key={id}>
              {title}
              <input name={id} defaultValue={entry.settings[id] ?? initial} />
            </label>
          ))}
          <button type="submit">{tr("設定を保存", "Save settings")}</button>
        </form>
      )}
    </article>
  );
}
