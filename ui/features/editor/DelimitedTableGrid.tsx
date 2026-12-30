import { useId, useState, type KeyboardEvent } from "react";
import { tr } from "../../shared/ja.ts";
import type { DelimitedTableData } from "./delimitedTable.ts";

const rowsPerPage = 40;
const columnsPerPage = 12;

export function delimitedCellLabel(row: number, column: number) {
  return tr(
    `${row + 1} 行 ${column + 1} 列`,
    `Row ${row + 1}, column ${column + 1}`,
  );
}

const heading =
  "sticky top-0 z-10 border-b border-r border-grove-line bg-grove-panel";
const rowNumber =
  "sticky left-0 border-b border-r border-grove-line bg-grove-panel px-2 py-1 text-right text-grove-dim";

export function DelimitedTableGrid({
  table,
  cellOpen,
  onSelect,
}: {
  table: DelimitedTableData;
  cellOpen: boolean;
  onSelect: (row: number, column: number, entry: HTMLButtonElement) => void;
}) {
  const [header, setHeader] = useState(false);
  const [rowPage, setRowPage] = useState(0);
  const [columnPage, setColumnPage] = useState(0);
  const cellDescriptions = useId();
  const rowStart = rowPage * rowsPerPage + Number(header);
  const rowEnd = Math.min(rowStart + rowsPerPage, table.rows.length);
  const columns = table.rows[0]?.length ?? 0;
  const columnStart = columnPage * columnsPerPage;
  const columnEnd = Math.min(columnStart + columnsPerPage, columns);
  const shownRows = table.rows.slice(rowStart, rowEnd);
  const rowRange = shownRows.length ? `${rowStart + 1}–${rowEnd}` : "0";
  const columnNumbers = Array.from(
    { length: columnEnd - columnStart },
    (_, index) => index + columnStart,
  );

  function moveCell(
    event: KeyboardEvent<HTMLButtonElement>,
    row: number,
    column: number,
  ) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key === "ArrowDown")
      row = header && row === 0 ? rowStart : row + 1;
    else if (event.key === "ArrowUp")
      row = header && row === rowStart ? 0 : row - 1;
    else if (event.key === "ArrowLeft") column--;
    else if (event.key === "ArrowRight") column++;
    else return;
    const next = event.currentTarget
      .closest("table")
      ?.querySelector<HTMLButtonElement>(
        `button[data-cell="${row},${column}"]`,
      );
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  function cellContents(row: number, column: number, value: string) {
    const description = `${cellDescriptions}-${row}-${column}`;
    const contents = (
      <span
        id={description}
        className="block max-h-5 max-w-[12rem] overflow-hidden text-ellipsis whitespace-pre"
      >
        {value.replace(/\r?\n/gu, "↵") || (
          <span aria-hidden="true" className="text-grove-dim">
            —
          </span>
        )}
      </span>
    );
    return (
      <button
        type="button"
        data-cell={`${row},${column}`}
        aria-label={delimitedCellLabel(row, column)}
        aria-describedby={value ? description : undefined}
        className="block min-h-7 w-full rounded-none! border-0! bg-transparent! px-2! py-1! text-left hover:bg-grove-sel! focus-visible:outline-offset-[-2px]"
        onClick={(event) => onSelect(row, column, event.currentTarget)}
        onKeyDown={(event) => moveCell(event, row, column)}
      >
        {contents}
      </button>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <label className="inline-flex items-center gap-2">
          <input
            type="checkbox"
            className="m-0! w-auto! accent-grove-green"
            checked={header}
            disabled={cellOpen}
            onChange={(event) => {
              setHeader(event.currentTarget.checked);
              setRowPage(0);
            }}
          />
          {tr("1 行目を見出しに使う", "Use first row as headers")}
        </label>
        <output className="text-grove-dim">
          {tr(
            `行 ${rowRange} / ${table.rows.length} · 列 ${columnStart + 1}–${columnEnd} / ${columns}`,
            `Rows ${rowRange} / ${table.rows.length} · Columns ${columnStart + 1}–${columnEnd} / ${columns}`,
          )}
        </output>
        {(rowPage > 0 || rowEnd < table.rows.length) && (
          <div className="flex gap-1">
            <button
              type="button"
              disabled={cellOpen || rowPage === 0}
              onClick={() => setRowPage(rowPage - 1)}
            >
              {tr("前の行", "Previous rows")}
            </button>
            <button
              type="button"
              disabled={cellOpen || rowEnd >= table.rows.length}
              onClick={() => setRowPage(rowPage + 1)}
            >
              {tr("次の行", "Next rows")}
            </button>
          </div>
        )}
        {columns > columnsPerPage && (
          <div className="flex gap-1">
            <button
              type="button"
              disabled={cellOpen || columnPage === 0}
              onClick={() => setColumnPage(columnPage - 1)}
            >
              {tr("前の列", "Previous columns")}
            </button>
            <button
              type="button"
              disabled={cellOpen || columnEnd >= columns}
              onClick={() => setColumnPage(columnPage + 1)}
            >
              {tr("次の列", "Next columns")}
            </button>
          </div>
        )}
      </div>
      <section
        aria-label={tr("セルの一覧", "Table cells")}
        className="min-h-0 min-w-0 overflow-auto rounded border border-grove-line"
      >
        <table className="w-full border-separate border-spacing-0 text-left text-xs">
          <thead>
            <tr>
              <th
                scope="col"
                className={`${heading} left-0 z-20 px-2 py-1 text-right text-grove-dim`}
              >
                {tr("行", "Row")}
              </th>
              {columnNumbers.map((column) => (
                <th scope="col" key={column} className={heading}>
                  {header ? (
                    cellContents(
                      0,
                      column,
                      table.rows[0]?.[column]?.value ?? "",
                    )
                  ) : (
                    <span className="block px-2 py-1 text-grove-dim">
                      {column + 1}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shownRows.map((row, index) => {
              const rowIndex = rowStart + index;
              return (
                <tr key={rowIndex} className="even:bg-grove-panel/40">
                  <th scope="row" className={rowNumber}>
                    {rowIndex + 1}
                  </th>
                  {columnNumbers.map((column) => (
                    <td
                      key={column}
                      className="border-b border-r border-grove-line font-mono"
                    >
                      {cellContents(rowIndex, column, row[column]?.value ?? "")}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </>
  );
}
