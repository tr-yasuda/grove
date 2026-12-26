import { InstalledPlugin } from "./InstalledPlugin.tsx";
import { Marketplace } from "./Marketplace.tsx";
import { useState, useEffect, useRef } from "react";
import { tr } from "../../shared/ja.ts";
import {
  manifest,
  MAX_PACKAGE_BYTES,
  isBundled,
  type Plugin,
} from "./sdk/manifest.ts";
import { install, type Installed } from "./installation.ts";
import { checkStartup } from "./runtime.ts";
import { PluginInfo } from "./PluginInfo.tsx";

type Props = {
  entries: Installed[];
  save: (next: Installed[]) => Promise<void>;
  loading: boolean;
  saving: boolean;
  repo?: string;
  unreadable: boolean;
};
type PendingInstall =
  | { kind: "package"; plugin: Plugin; origin: string }
  | { kind: "rollback"; plugin: Plugin };

export function Manager({
  entries,
  save,
  repo,
  unreadable,
  loading,
  saving,
}: Props) {
  const disk = useRef<HTMLInputElement>(null);
  const [market, setMarket] = useState(false);
  const [pending, setPending] = useState<PendingInstall>();
  const [error, setError] = useState("");
  const [working, setBusy] = useState(false);
  const busy = working || saving;
  const [controller] = useState(() => new AbortController());
  useEffect(() => () => controller.abort(), [controller]);
  const installedTab = useRef<HTMLButtonElement>(null);
  const confirmation = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  function review(candidate: PendingInstall) {
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setPending(candidate);
  }
  useEffect(() => {
    if (pending) confirmation.current?.focus();
    else {
      trigger.current?.focus();
      trigger.current = null;
    }
  }, [pending]);
  const prior = entries.find((entry) => entry.plugin.id === pending?.plugin.id);
  async function readPackage(file: File) {
    setBusy(true);
    setError("");
    try {
      if (file.size > MAX_PACKAGE_BYTES) throw Error();
      const plugin = manifest.parse(JSON.parse(await file.text()));
      if (isBundled(plugin)) throw Error();
      review({ kind: "package", plugin, origin: file.name });
    } catch {
      setError(
        tr(
          "対応する API 1 のパッケージを選んでください（最大 1 MiB）。",
          "Choose an API 1 package (up to 1 MiB).",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  function saveEntry(next: Installed) {
    const index = entries.findIndex(
      (entry) => entry.plugin.id === next.plugin.id,
    );
    return commit(index < 0 ? [...entries, next] : entries.with(index, next));
  }

  function uninstall(id: string) {
    void commit(entries.filter((entry) => entry.plugin.id !== id));
  }

  async function commit(next: Installed[]) {
    try {
      await save(next);
      if (pending) trigger.current = installedTab.current;
      setMarket(false);
      setPending(undefined);
      setError("");
    } catch {
      setError(
        tr(
          "保存できませんでした。変更前の設定を保持しています。",
          "Could not save. Previous settings retained.",
        ),
      );
    }
  }
  async function confirmInstall(plugin: Plugin) {
    setBusy(true);
    try {
      const entry = install(plugin, prior);
      await checkStartup(plugin, controller.signal);
      if (!controller.signal.aborted) await saveEntry(entry);
    } catch {
      setError(
        tr(
          "起動を確認できませんでした。インストールしていません。",
          "Startup failed. Package not installed.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="dialog w-[min(660px,90vw)]! wrap-anywhere [&_article]:py-2 [&_article_p]:my-1 [&_article_h4]:my-1">
      <h3>{tr("プラグイン", "Plugins")}</h3>
      {saving && <output>{tr("保存中…", "Saving…")}</output>}
      {error && <p role="alert">{error}</p>}
      {loading ? (
        <output>{tr("読み込み中…", "Loading…")}</output>
      ) : unreadable ? (
        <p role="alert">
          {tr(
            "保存データを読み取れないため拡張を停止しました。",
            "Plugins suspended. Could not read saved data.",
          )}
        </p>
      ) : (
        pending && (
          <article tabIndex={-1} ref={confirmation}>
            <PluginInfo plugin={pending.plugin} prior={prior?.plugin} />
            {pending.kind === "package" && (
              <p>
                {tr("配布元", "Source")} · <bdi>{pending.origin}</bdi>
              </p>
            )}
            <p>
              {prior
                ? tr(
                    "同じ ID の拡張を全プロジェクトで置き換えます。設定と有効範囲を引き継ぎます。",
                    "Replaces the same ID in all projects, keeping its settings and scope.",
                  )
                : tr(
                    "全プロジェクトで有効になります。",
                    "Enables this plugin for all projects.",
                  )}
            </p>
            <p>
              {tr(
                "作者の身元は未確認です。信頼できる配布元か確認してください。",
                "Publisher unverified. Check that you trust the source.",
              )}
            </p>
            <button
              type="button"
              disabled={busy}
              className="primary"
              onClick={() => void confirmInstall(pending.plugin)}
            >
              {pending.kind === "rollback"
                ? tr("切り戻す", "Roll back")
                : prior
                  ? tr("更新", "Update")
                  : tr("インストール", "Install")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPending(undefined);
                setError("");
              }}
            >
              {tr("キャンセル", "Cancel")}
            </button>
          </article>
        )
      )}
      {!loading && !unreadable && (
        <div hidden={!!pending}>
          <div className="flex flex-wrap items-center gap-1 pb-2">
            <input
              ref={disk}
              hidden
              aria-label={tr("ディスクからインストール", "Install from disk")}
              disabled={busy}
              type="file"
              onChange={({ currentTarget }) => {
                const file = currentTarget.files?.[0];
                currentTarget.value = "";
                if (file) void readPackage(file);
              }}
            />
            <button
              type="button"
              disabled={busy}
              aria-pressed={market}
              className={market ? "selected" : ""}
              onClick={() => setMarket(true)}
            >
              Marketplace
            </button>
            <button
              type="button"
              disabled={busy}
              className={market ? "" : "selected"}
              ref={installedTab}
              aria-pressed={!market}
              onClick={() => setMarket(false)}
            >
              {tr("インストール済み", "Installed")}
            </button>
            <button
              type="button"
              className="ml-auto border border-solid border-grove-line"
              disabled={busy}
              onClick={() => disk.current?.click()}
            >
              {tr("ディスクからインストール", "Install from disk")}
            </button>
          </div>
          <div inert={busy} hidden={market}>
            {entries.map((entry) => (
              <InstalledPlugin
                key={entry.plugin.id}
                entry={entry}
                repo={repo}
                saveEntry={saveEntry}
                uninstall={uninstall}
                restore={(plugin) => review({ kind: "rollback", plugin })}
              />
            ))}
          </div>
        </div>
      )}
      {market && (
        <div hidden={!!pending} inert={busy}>
          <Marketplace
            select={(plugin, source) => {
              setError("");
              review({ kind: "package", plugin, origin: source });
            }}
          />
        </div>
      )}
    </section>
  );
}
