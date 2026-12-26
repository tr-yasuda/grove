import { tr } from "../../shared/ja.ts";
import type { Plugin } from "./sdk/manifest.ts";
export function PluginInfo({
  plugin,
  prior,
}: {
  plugin: Plugin;
  prior?: Plugin;
}) {
  const labels = {
    document: tr("プレビューした文書の全文", "Previewed document text"),
    changes: tr("変更ファイル名と状態", "Changed paths and status"),
    session: tr("セッション名と状態", "Session name and state"),
  };
  return (
    <>
      <h4>
        {plugin.name} · {prior && prior.version + " → "}
        {plugin.version}
      </h4>
      <p>
        {plugin.id} · {plugin.description}
      </p>
      <p>
        {[
          ...plugin.commands.map((c) => c.title),
          ...plugin.preview.map((ext) => "." + ext),
        ].join(" · ")}
      </p>
      <p>
        {tr("読み取り権限", "Read access")} ·{" "}
        {plugin.permissions
          .map(
            (key) =>
              (prior && !prior.permissions.includes(key)
                ? tr("追加 ", "New ")
                : "") + labels[key],
          )
          .join(", ") || tr("なし", "None")}
      </p>
    </>
  );
}
