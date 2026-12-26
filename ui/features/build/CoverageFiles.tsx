import { useId, useState } from "react";
import { tr } from "../../shared/ja.ts";
import type { LcovFile } from "./lcov.ts";

const FILES_PER_PAGE = 20;

export function CoverageFiles({ files }: { files: LcovFile[] }) {
  const filesGroup = useId();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const nameQuery = query.trim().toLowerCase();
  const matching = nameQuery
    ? files.filter(({ path }) => path.toLowerCase().includes(nameQuery))
    : files;
  const pageCount = Math.ceil(matching.length / FILES_PER_PAGE);
  const visible = matching.slice(
    page * FILES_PER_PAGE,
    (page + 1) * FILES_PER_PAGE,
  );
  return (
    <div className="mt-3">
      <p className="mb-2">
        {tr(
          "計測時のソース版は未確認です。ファイルと行番号はレポートの記録です。",
          "Source version unverified. File paths and line numbers come from the report.",
        )}
      </p>
      {files.length > 1 && (
        <label>
          {tr("ファイル名で絞り込む", "Filter by file name")}
          <input
            value={query}
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
          />
        </label>
      )}
      <output className="mb-1 block text-xs text-grove-dim">
        {matching.length === 0
          ? tr("一致するファイルがありません。", "No matching files.")
          : tr(
              `${matching.length} ファイル`,
              `${matching.length} ${matching.length === 1 ? "file" : "files"}`,
            )}
      </output>
      {visible.map(({ path, lineCount, missedCount, missedRanges }) => {
        const label = (
          <>
            <code className="whitespace-pre-wrap">{path}</code>
            <span className="ml-2 text-xs text-grove-dim">
              {lineCount
                ? tr(
                    `未実行 ${missedCount} / ${lineCount} 行`,
                    `${missedCount} of ${lineCount} lines missed`,
                  )
                : tr("行の計測記録なし", "No line data")}
            </span>
          </>
        );
        if (missedCount === 0) {
          return (
            <div
              key={path}
              className="border-t border-grove-line py-2 wrap-anywhere"
            >
              {label}
            </div>
          );
        }
        const lines = missedRanges.join(", ");
        return (
          <details
            name={filesGroup}
            key={path}
            className="border-t border-grove-line"
          >
            <summary className="cursor-pointer py-2 wrap-anywhere">
              {label}
            </summary>
            <p className="max-h-40 overflow-auto pb-2 wrap-anywhere">
              {tr(`未実行の行 ${lines}`, `Uncovered lines: ${lines}`)}
            </p>
          </details>
        );
      })}
      {pageCount > 1 && (
        <nav
          aria-label={tr("レポートのページ", "Report pages")}
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {tr("前のページ", "Previous page")}
          </button>
          <span aria-live="polite">
            {page + 1} / {pageCount}
          </span>
          <button
            type="button"
            disabled={page + 1 === pageCount}
            onClick={() => setPage(page + 1)}
          >
            {tr("次のページ", "Next page")}
          </button>
        </nav>
      )}
    </div>
  );
}
