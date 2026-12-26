import { useId, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { CoverageFileEntry } from "./CoverageFileEntry.tsx";
import type { JaCoCoFile } from "./jacoco.ts";
import type { LcovFile } from "./lcov.ts";

const FILES_PER_PAGE = 20;

export function CoverageFiles({ files }: { files: (LcovFile | JaCoCoFile)[] }) {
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
        {files.length === 0
          ? tr(
              "ソースファイルの記録がありません。",
              "No source files in the report.",
            )
          : matching.length === 0
            ? tr("一致するファイルがありません。", "No matching files.")
            : tr(
                `${matching.length} ファイル`,
                `${matching.length} ${matching.length === 1 ? "file" : "files"}`,
              )}
      </output>
      {visible.map((file) => (
        <CoverageFileEntry
          key={
            "groupPath" in file
              ? JSON.stringify([
                  file.groupPath.map(({ position }) => position),
                  file.path,
                ])
              : file.path
          }
          file={file}
          detailsGroup={filesGroup}
        />
      ))}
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
