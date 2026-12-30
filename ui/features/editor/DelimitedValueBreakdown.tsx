import { useMemo, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { delimitedValueSummary } from "./delimitedValueSummary.ts";

const valuesPerPage = 20;
const valuePreview = /^.{0,80}/su;

function ValueText({ value }: { value: string }) {
  if (!value) return tr("（空欄）", "(empty)");
  const text = JSON.stringify(value);
  const preview = valuePreview.exec(text)?.[0] ?? "";
  if (preview.length === text.length) return text;
  return (
    <details>
      <summary className="cursor-pointer">
        <span className="inline-block max-w-[65%] truncate align-top">
          {preview}…
        </span>
        <span className="ml-2 text-grove-dim">{tr("全文", "Full value")}</span>
      </summary>
      <textarea
        readOnly
        rows={3}
        value={text}
        aria-label={tr("値の全文", "Entire value")}
        className="block w-full resize-y rounded border border-grove-line bg-grove-dark p-1"
      />
    </details>
  );
}

export function DelimitedValueBreakdown({
  values,
  jumpToRows,
}: {
  values: readonly string[];
  jumpToRows: (rows: readonly number[]) => void;
}) {
  const { groups, emptyCount } = useMemo(() => {
    const rowsByValue = delimitedValueSummary(values);
    return {
      groups: Array.from(rowsByValue),
      emptyCount: rowsByValue.get("")?.length ?? 0,
    };
  }, [values]);
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(groups.length / valuesPerPage));
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * valuesPerPage;
  const shown = groups.slice(start, start + valuesPerPage);

  return (
    <div className="grid min-w-0 gap-2">
      <dl className="m-0 flex flex-wrap gap-x-4 gap-y-1">
        {[
          [tr("件数", "Rows"), values.length],
          [tr("空欄", "Empty"), emptyCount],
          [tr("異なる値", "Distinct values"), groups.length],
        ].map(([label, count]) => (
          <div key={label} className="flex items-baseline gap-2">
            <dt className="text-grove-dim">{label}</dt>
            <dd className="m-0 font-mono">{count}</dd>
          </div>
        ))}
      </dl>
      {groups.length ? (
        <div className="max-h-[clamp(3.5rem,19dvh,11rem)] overflow-auto rounded border border-grove-line">
          <table
            aria-label={tr("値の頻度", "Value frequency")}
            className="w-full table-fixed text-left"
          >
            <thead className="sticky top-0 bg-grove-panel">
              <tr className="border-b border-grove-line text-grove-dim">
                <th scope="col" className="px-2 py-1">
                  {tr("値", "Value")}
                </th>
                <th scope="col" className="w-12 py-1 text-right">
                  {tr("件数", "Count")}
                </th>
                <th scope="col" className="w-24 px-2 py-1 text-right">
                  {tr("移動", "Navigate")}
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map(([value, rows]) => (
                <tr key={value} className="border-b border-grove-line/50">
                  <td className="px-2 py-1 align-top font-mono whitespace-pre-wrap wrap-anywhere">
                    <ValueText value={value} />
                  </td>
                  <td className="py-1 text-right align-top font-mono">
                    {rows.length}
                  </td>
                  <td className="px-2 py-1 text-right align-top">
                    <button type="button" onClick={() => jumpToRows(rows)}>
                      {tr("元の行へ", "Go to row")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="m-0">
          {tr(
            "集計するデータ行がありません。",
            "There are no data rows to summarize.",
          )}
        </p>
      )}
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={currentPage === 1}
            onClick={() => setPage(currentPage - 1)}
          >
            {tr("前の値", "Previous values")}
          </button>
          <label className="flex items-center gap-1">
            {tr("値のページ", "Value page")}
            <select
              value={currentPage}
              className="min-w-14 max-w-none"
              onChange={(event) => setPage(Number(event.currentTarget.value))}
            >
              {Array.from({ length: totalPages }, (_, index) => (
                <option key={index + 1} value={index + 1}>
                  {index + 1}
                </option>
              ))}
            </select>
          </label>
          <span className="text-grove-dim">/ {totalPages}</span>
          <button
            type="button"
            disabled={currentPage === totalPages}
            onClick={() => setPage(currentPage + 1)}
          >
            {tr("次の値", "Next values")}
          </button>
        </div>
      )}
    </div>
  );
}
