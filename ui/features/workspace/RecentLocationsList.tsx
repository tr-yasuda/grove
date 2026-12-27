import { useState } from "react";
import { FileCode2 } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";
import type { RecentLocation } from "./recentFiles.ts";

export function RecentLocationsList({
  locations,
  open,
  showFiles,
  close,
}: {
  locations: RecentLocation[];
  open: (
    location: RecentLocation,
    report: (message: string) => void,
  ) => Promise<boolean>;
  showFiles: () => void;
  close: () => void;
}) {
  const [editedOnly, setEditedOnly] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const visible = editedOnly
    ? locations.filter((location) => location.kind === "edited")
    : locations;
  async function openLocation(location: RecentLocation) {
    if (opening) return;
    setError("");
    setOpening(true);
    try {
      await open(location, setError);
    } finally {
      setOpening(false);
    }
  }
  return (
    <section className="palette max-w-[520px]">
      <h3 className="m-0 border-b border-grove-line px-4 py-3 text-sm font-medium">
        {ja("Recent locations")}
      </h3>
      <label className="flex items-center gap-2 px-4 py-2 text-sm">
        <input
          type="checkbox"
          className="size-4 flex-none accent-grove-green focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-grove-green"
          checked={editedOnly}
          onChange={(event) => setEditedOnly(event.currentTarget.checked)}
        />
        {tr("編集箇所だけ", "Edited only")}
      </label>
      {error && (
        <p
          role="alert"
          className="m-0 wrap-anywhere border-y border-grove-line px-4 py-2 text-sm text-[#ffd7ce]"
        >
          {error}
        </p>
      )}
      {opening && (
        <output className="block px-4 py-2 text-sm text-grove-dim">
          {tr("位置を照合中…", "Checking the location…")}
        </output>
      )}
      {visible.length ? (
        <ul
          className="results m-0 max-h-[48vh] list-none overflow-y-auto"
          aria-busy={opening}
        >
          {visible.map((location) => {
            const coordinates = tr(
              `${location.line} 行・${location.column} 列`,
              `Line ${location.line}, column ${location.column}`,
            );
            const kind =
              location.kind === "edited"
                ? tr("編集", "Edited")
                : tr("閲覧", "Viewed");
            return (
              <li
                key={JSON.stringify([
                  location.path,
                  location.line,
                  location.column,
                ])}
              >
                <button
                  type="button"
                  aria-label={`${location.path} · ${coordinates} · ${kind}`}
                  aria-disabled={opening || undefined}
                  className="items-start gap-2 text-left"
                  onClick={() => void openLocation(location)}
                >
                  <FileCode2 aria-hidden="true" className="shrink-0" />
                  <span className="min-w-0 flex-1 wrap-anywhere font-mono whitespace-normal">
                    {location.path}
                  </span>
                  <span className="shrink-0 text-right text-xs text-grove-dim">
                    {coordinates}
                    <span className="block">{kind}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <output className="block px-4 py-4 text-sm text-grove-dim">
          {editedOnly
            ? tr(
                "このセッションに保存した編集箇所はありません。",
                "No saved edits in this session.",
              )
            : tr(
                "このセッションに最近の位置はありません。",
                "No recent locations in this session.",
              )}
        </output>
      )}
      <div className="flex justify-between gap-2 border-t border-grove-line px-3 py-2">
        <button type="button" onClick={close}>
          {tr("閉じる", "Close")}
        </button>
        <button type="button" onClick={showFiles}>
          {ja("Recent files")}
        </button>
      </div>
    </section>
  );
}
