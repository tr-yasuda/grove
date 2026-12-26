import { useMemo, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import example from "./sdk/example.grove.json" with { type: "json" };
import {
  catalog,
  manifest,
  MAX_CATALOG_BYTES,
  type Plugin,
} from "./sdk/manifest.ts";
import { PluginInfo } from "./PluginInfo.tsx";

// Match the command palette's result limit to bound the initial DOM.
const PAGE_SIZE = 60;
const defaults = [manifest.parse(example)];
export function Marketplace({
  select,
}: {
  select: (plugin: Plugin, source: string) => void;
}) {
  const [plugins, setPlugins] = useState(defaults);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [query, setQuery] = useState("");
  const [url, setUrl] = useState("");
  const [origin, setOrigin] = useState(tr("同梱カタログ", "Built-in catalog"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function load(file?: File) {
    setBusy(true);
    setError(false);
    try {
      if (file && file.size > MAX_CATALOG_BYTES) throw Error();
      const data = file ? await file.text() : await call("pluginCatalog", url);
      const next = catalog.parse(JSON.parse(data));
      setPlugins(next);
      setOrigin(file?.name ?? url);
      setQuery("");
      setLimit(PAGE_SIZE);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const search = query.toLowerCase();
  const index = useMemo(
    () =>
      plugins.map(({ id, name, description, commands }) =>
        [id, name, description, ...commands.map((command) => command.title)]
          .join(" ")
          .toLowerCase(),
      ),
    [plugins],
  );
  const matches = search
    ? plugins.filter((_, i) => index[i].includes(search))
    : plugins;
  return (
    <div>
      <details>
        <summary className="cursor-pointer py-2">
          {tr("配布元を変更", "Change catalog")}
        </summary>
        <form
          className="flex gap-2 items-center"
          onSubmit={(e) => {
            e.preventDefault();
            void load();
          }}
        >
          <input
            type="url"
            disabled={busy}
            required
            aria-label={tr("カタログ URL", "Catalog URL")}
            placeholder="https://…/catalog.json"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button type="submit" disabled={busy}>
            {tr("取得", "Fetch")}
          </button>
        </form>
        <label>
          {tr("カタログを開く", "Open catalog")}
          <input
            type="file"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void load(file);
            }}
          />
        </label>
      </details>
      {error && (
        <p role="alert">
          {tr(
            "取得に失敗しました。HTTPS とカタログ形式（全体 4 MiB、各拡張 1 MiB まで）を確認してください。",
            "Load failed. Check HTTPS and catalog format (4 MiB total, 1 MiB per plugin).",
          )}
        </p>
      )}
      <p>{busy ? tr("取得中…", "Loading…") : origin}</p>
      <input
        type="search"
        aria-label={tr("プラグインを検索", "Search plugins")}
        placeholder={tr("プラグインを検索", "Search plugins")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setLimit(PAGE_SIZE);
        }}
      />
      {!matches.length && (
        <p>{tr("一致するプラグインはありません。", "No matching plugins.")}</p>
      )}
      {matches.slice(0, limit).map((plugin) => (
        <article
          className="border-0 border-t border-solid border-grove-line"
          key={plugin.id + ":" + plugin.version}
        >
          <PluginInfo plugin={plugin} />
          <button
            type="button"
            disabled={busy}
            onClick={() => select(plugin, origin)}
          >
            {tr("詳細", "Details")}
          </button>
        </article>
      ))}
      {limit < matches.length && (
        <button type="button" onClick={() => setLimit(limit + PAGE_SIZE)}>
          {tr("さらに表示", "Show more")}
        </button>
      )}
    </div>
  );
}
