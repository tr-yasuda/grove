import { useId, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { QueryChart } from "./QueryChart.tsx";
import {
  queryCellText,
  type QueryCell,
  type QueryTable,
} from "./queryResult.ts";

const resultAction =
  "rounded border border-[#557463] px-2 py-0.5 text-[12px] enabled:hover:bg-[#26392e]";
const resultRowFocus =
  "focus:bg-[#284738] focus:outline-2 focus:-outline-offset-2 focus:outline-[#b0ecd1]";

function resultRowLabel(rowIndex: number) {
  return tr(`${rowIndex + 1} 行目`, `Row ${rowIndex + 1}`);
}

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
  const [transposed, setTransposed] = useState(false);
  const resultTable = useRef<HTMLTableElement>(null);
  const resultLabel = tr(`結果 ${index + 1}`, `Result ${index + 1}`);

  function revealResultRow(rowIndex: number) {
    const tableElement = resultTable.current;
    if (!transposed) {
      tableElement?.tBodies[0]?.rows.item(rowIndex)?.focus();
      return;
    }

    const viewport = tableElement?.parentElement;
    const header = tableElement?.tHead?.rows[0];
    const target = header?.cells.item(rowIndex + 1);
    if (!viewport || !header || !target) return;
    viewport.style.setProperty(
      "--query-table-heading-width",
      `${header.cells[0].getBoundingClientRect().width}px`,
    );
    target.focus({ preventScroll: true });
    viewport.scrollIntoView?.({ block: "start", inline: "nearest" });
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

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
          className={resultAction}
        >
          {showChart
            ? tr("グラフを閉じる", "Hide chart")
            : tr("グラフを表示", "Show chart")}
        </button>
        <button
          type="button"
          aria-pressed={transposed}
          disabled={table.rows.length === 0}
          onClick={() => setTransposed(!transposed)}
          className={`${resultAction} aria-pressed:bg-[#26392e] disabled:opacity-55`}
        >
          {tr("行と列を入れ替える", "Transpose rows and columns")}
        </button>
      </div>
      {showChart && (
        <div id={chartId}>
          <QueryChart table={table} onRevealRow={revealResultRow} />
        </div>
      )}
      <div
        key={transposed ? "columns" : "rows"}
        role={transposed ? "region" : undefined}
        aria-label={
          transposed
            ? tr("転置した結果表", "Transposed result table")
            : undefined
        }
        tabIndex={transposed ? 0 : undefined}
        className={
          transposed
            ? "max-h-[35vh] overflow-auto scroll-ps-[var(--query-table-heading-width)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#b0ecd1]"
            : "overflow-x-auto"
        }
      >
        <table
          ref={resultTable}
          aria-labelledby={resultLabelId}
          className={
            transposed
              ? "w-max border-separate! border-spacing-0 [&_td]:max-w-[144px] [&_td]:wrap-anywhere [&_td]:whitespace-pre-wrap [&_tbody_th]:align-top [&_td]:align-top"
              : undefined
          }
        >
          {transposed ? (
            <TransposedQueryRows table={table} />
          ) : (
            <StandardQueryRows table={table} />
          )}
        </table>
      </div>
    </section>
  );
}

function StandardQueryRows({ table }: { table: QueryTable }) {
  return (
    <>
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
      <tbody>
        {table.rows.map((row, rowIndex) => (
          <tr
            key={rowIndex}
            tabIndex={-1}
            aria-label={resultRowLabel(rowIndex)}
            className={resultRowFocus}
          >
            <th
              scope="row"
              className="text-right font-normal tabular-nums text-[#b1c2b8]"
            >
              {rowIndex + 1}
            </th>
            {row.map((cell, columnIndex) => (
              <QueryResultCell key={columnIndex} cell={cell} />
            ))}
          </tr>
        ))}
      </tbody>
    </>
  );
}

function TransposedQueryRows({ table }: { table: QueryTable }) {
  const fixedColumn =
    "sticky start-0 min-w-[80px] max-w-[112px] border-r border-[#40554a] bg-[#1d2b23] px-2 py-1 wrap-anywhere";
  return (
    <>
      <thead className="sticky top-0 z-20 bg-[#1d2b23]">
        <tr>
          <th scope="col" className={`${fixedColumn} whitespace-nowrap`}>
            {tr("元の列", "Column")}
          </th>
          {table.rows.map((_, rowIndex) => (
            <th
              key={rowIndex}
              scope="col"
              tabIndex={-1}
              className={`min-w-18 px-2 py-1 whitespace-nowrap ${resultRowFocus}`}
            >
              {resultRowLabel(rowIndex)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.columns.map((column, columnIndex) => (
          <tr key={columnIndex}>
            <th scope="row" className={`${fixedColumn} z-10 text-start`}>
              {columnIndex + 1}.{" "}
              {column.trim() ? column : tr("名前なし", "Unnamed")}
            </th>
            {table.rows.map((row, rowIndex) => (
              <QueryResultCell key={rowIndex} cell={row[columnIndex]} />
            ))}
          </tr>
        ))}
      </tbody>
    </>
  );
}

function QueryResultCell({ cell }: { cell: QueryCell }) {
  return (
    <td
      className={
        typeof cell === "number" || typeof cell === "bigint"
          ? "whitespace-nowrap tabular-nums"
          : cell === null || (typeof cell === "object" && cell.kind === "blob")
            ? "italic"
            : undefined
      }
    >
      {queryCellText(cell)}
      {cell !== null &&
        typeof cell === "object" &&
        cell.kind === "truncated" && (
          <span title={tr("残りの文字を省略", "Remaining text omitted")}>
            …
          </span>
        )}
    </td>
  );
}
