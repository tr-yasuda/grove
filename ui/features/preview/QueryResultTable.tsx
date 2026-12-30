import { useId, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { QueryChart } from "./QueryChart.tsx";
import { queryCellText, type QueryTable } from "./queryResult.ts";

export function QueryResultTable({
  table,
  index,
}: {
  table: QueryTable;
  index: number;
}) {
  const resultLabelId = useId();
  const chartId = useId();
  const [showChart, setShowChart] = useState(false);
  const tableBody = useRef<HTMLTableSectionElement>(null);
  const resultLabel = tr(`結果 ${index + 1}`, `Result ${index + 1}`);

  return (
    <section aria-labelledby={resultLabelId} className="space-y-2 pb-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 id={resultLabelId} className="font-medium">
          {resultLabel}
        </h3>
        <button
          type="button"
          aria-expanded={showChart}
          aria-controls={showChart ? chartId : undefined}
          onClick={() => setShowChart(!showChart)}
          className="rounded border border-[#557463] px-2 py-0.5 text-[12px] hover:bg-[#26392e]"
        >
          {showChart
            ? tr("グラフを閉じる", "Hide chart")
            : tr("グラフを表示", "Show chart")}
        </button>
      </div>
      {showChart && (
        <div id={chartId}>
          <QueryChart
            table={table}
            onRevealRow={(rowIndex) =>
              tableBody.current?.rows.item(rowIndex)?.focus()
            }
          />
        </div>
      )}
      <div className="overflow-x-auto">
        <table aria-labelledby={resultLabelId}>
          <thead>
            <tr>
              <th scope="col" className="whitespace-nowrap text-right">
                {tr("行", "Row")}
              </th>
              {table.columns.map((column, columnIndex) => (
                <th key={columnIndex} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody ref={tableBody}>
            {table.rows.map((row, rowIndex) => (
              <tr
                key={rowIndex}
                tabIndex={-1}
                aria-label={tr(`${rowIndex + 1} 行目`, `Row ${rowIndex + 1}`)}
                className="focus:bg-[#284738] focus:outline-2 focus:-outline-offset-2 focus:outline-[#b0ecd1]"
              >
                <th
                  scope="row"
                  className="text-right font-normal tabular-nums text-[#b1c2b8]"
                >
                  {rowIndex + 1}
                </th>
                {row.map((cell, columnIndex) => (
                  <td
                    key={columnIndex}
                    className={
                      typeof cell === "number" || typeof cell === "bigint"
                        ? "whitespace-nowrap tabular-nums"
                        : cell === null ||
                            (typeof cell === "object" && cell.kind === "blob")
                          ? "italic"
                          : undefined
                    }
                  >
                    {queryCellText(cell)}
                    {cell !== null &&
                      typeof cell === "object" &&
                      cell.kind === "truncated" && (
                        <span
                          title={tr(
                            "残りの文字を省略",
                            "Remaining text omitted",
                          )}
                        >
                          …
                        </span>
                      )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
