import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import type { JaCoCoBranchLine } from "./jacoco.ts";

const BRANCH_LINES_PER_PAGE = 20;

export function CoverageBranches({ lines }: { lines: JaCoCoBranchLine[] }) {
  const [page, setPage] = useState(0);
  const pageCount = Math.ceil(lines.length / BRANCH_LINES_PER_PAGE);
  const start = page * BRANCH_LINES_PER_PAGE;
  return (
    <>
      <table className="mb-2 w-full text-left text-xs">
        <caption className="text-left">{tr("分岐", "Branches")}</caption>
        <thead>
          <tr>
            <th scope="col">{tr("行", "Line")}</th>
            <th scope="col">{tr("実行済み / 総数", "Covered / Total")}</th>
          </tr>
        </thead>
        <tbody>
          {lines
            .slice(start, start + BRANCH_LINES_PER_PAGE)
            .map(({ line, covered, total }) => (
              <tr key={line}>
                <th scope="row">{line}</th>
                <td>
                  {covered} / {total}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      {pageCount > 1 && (
        <nav
          aria-label={tr("分岐のページ", "Branch pages")}
          className="mb-2 flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {tr("前の分岐ページ", "Previous branch page")}
          </button>
          <span aria-live="polite">
            {page + 1} / {pageCount}
          </span>
          <button
            type="button"
            disabled={page + 1 === pageCount}
            onClick={() => setPage(page + 1)}
          >
            {tr("次の分岐ページ", "Next branch page")}
          </button>
        </nav>
      )}
    </>
  );
}
