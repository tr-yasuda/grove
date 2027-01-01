import { useId, type Ref } from "react";
import { ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type { SnapshotCell, SnapshotRows } from "./snapshotData.ts";

const cellClass =
  "max-w-[16rem] border-b border-[#29362d] px-2 py-1 whitespace-pre-wrap wrap-anywhere select-text";

function formatCell(cell: SnapshotCell) {
  if (cell === null) return <span className="text-[#a4b4aa]">NULL</span>;
  if (typeof cell === "string") return cell.replaceAll("\0", "\\0");
  return (
    <span className="text-[#a4b4aa]">
      {"bytes" in cell
        ? `BLOB (${cell.bytes} B)`
        : tr("不正な符号化の文字列", "Invalid text encoding")}
    </span>
  );
}

type TableLayoutProps = {
  table: SnapshotRows;
  onOpenParent?: (rowIndex: number) => void;
};

export function SqliteTableRows({
  table,
  filtered = false,
  transposed = false,
  onOpenParent,
  status,
  scrollContainer,
}: TableLayoutProps & {
  status?: string;
  scrollContainer?: Ref<HTMLElement>;
  filtered?: boolean;
  transposed?: boolean;
}) {
  const rowCount = table.rows.length;
  let rowStatus: string;
  if (filtered && rowCount === 0) {
    rowStatus = tr("一致する行がありません。", "No matching rows.");
  } else if (table.moreRows) {
    rowStatus = filtered
      ? tr(
          `${rowCount} 行を表示中。続く一致行は省略しています。`,
          `Showing ${rowCount} matching rows. More matches are omitted.`,
        )
      : tr(
          `${rowCount} 行を表示中。続く行は省略しています。`,
          `Showing ${rowCount} rows. More rows are omitted.`,
        );
  } else if (filtered) {
    rowStatus = tr(
      `${rowCount} 行が一致しました。`,
      rowCount === 1 ? "1 matching row" : `${rowCount} matching rows`,
    );
  } else {
    rowStatus = tr(
      `${rowCount} 行`,
      rowCount === 1 ? "1 row" : `${rowCount} rows`,
    );
  }
  return (
    <>
      <output className="text-[#a4b4aa]">{status ?? rowStatus}</output>
      <section
        ref={scrollContainer}
        aria-label={tr("テーブルの行", "Table rows")}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Tab must reach the scroll region even when its headers contain buttons.
        tabIndex={transposed ? 0 : undefined}
        className={`min-h-24 overflow-auto rounded border border-[#2a4033] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#b0ecd1] ${transposed ? "scroll-ps-32 scroll-pe-8" : ""}`}
      >
        {transposed ? (
          <TransposedTable table={table} onOpenParent={onOpenParent} />
        ) : (
          <StandardTable table={table} onOpenParent={onOpenParent} />
        )}
      </section>
    </>
  );
}

function OpenParentButton({
  onClick,
  descriptionId,
}: {
  onClick: () => void;
  descriptionId?: string;
}) {
  const label = tr("参照先の行", "Referenced row");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-describedby={descriptionId}
      className="px-1.5! py-0.5! text-[#b4dfbc]"
      onClick={onClick}
    >
      <ChevronRight aria-hidden="true" />
    </button>
  );
}

function StandardTable({ table, onOpenParent }: TableLayoutProps) {
  return (
    <table className="w-full border-collapse text-left text-xs">
      <thead className="sticky top-0 bg-[#1d2b23]">
        <tr>
          {onOpenParent && (
            <th
              scope="col"
              className="border-b border-[#2a4033] px-2 py-1.5 text-center whitespace-nowrap"
            >
              {tr("参照先", "Parent")}
            </th>
          )}
          {table.columns.map((column, index) => (
            <th
              key={index}
              scope="col"
              className="min-w-18 max-w-[16rem] border-b border-[#2a4033] px-2 py-1.5 wrap-anywhere"
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, index) => (
          <tr key={index} className="even:bg-[#1b231e]">
            {onOpenParent && (
              <th
                scope="row"
                className="border-b border-[#29362d] px-2 py-1 text-center"
              >
                <OpenParentButton onClick={() => onOpenParent(index)} />
              </th>
            )}
            {row.map((cell, position) => (
              <td key={position} className={cellClass}>
                {formatCell(cell)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TransposedTable({ table, onOpenParent }: TableLayoutProps) {
  const headerId = useId();
  return (
    <table className="w-full border-separate border-spacing-0 text-left text-xs">
      <thead className="sticky top-0 z-20 bg-[#1d2b23]">
        <tr>
          <th
            scope="col"
            className="sticky left-0 min-w-24 max-w-32 border-r border-b border-[#2a4033] bg-[#1d2b23] px-2 py-1.5 wrap-anywhere"
          >
            {tr("元の列", "Original column")}
          </th>
          {table.rows.map((_, rowIndex) => {
            const rowLabel = tr(
              `表示行 ${rowIndex + 1}`,
              `Displayed row ${rowIndex + 1}`,
            );
            const labelId = `${headerId}-${rowIndex}`;
            return (
              <th
                key={rowIndex}
                scope="col"
                aria-labelledby={labelId}
                className="min-w-18 border-b border-[#2a4033] px-1.5 py-1.5 whitespace-nowrap"
              >
                <span id={labelId} className="sr-only">
                  {rowLabel}
                </span>
                <div className="flex items-center gap-1">
                  <span aria-hidden="true">
                    {tr(`表示行 ${rowIndex + 1}`, `Row ${rowIndex + 1}`)}
                  </span>
                  {onOpenParent && (
                    <OpenParentButton
                      onClick={() => onOpenParent(rowIndex)}
                      descriptionId={labelId}
                    />
                  )}
                </div>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {table.columns.map((column, columnIndex) => (
          <tr key={columnIndex} className="even:bg-[#1b231e]">
            <th
              scope="row"
              className="sticky left-0 z-10 max-w-32 border-r border-b border-[#29362d] bg-[#1d2b23] px-2 py-1 align-top wrap-anywhere"
            >
              {column}
            </th>
            {table.rows.map((row, rowIndex) => (
              <td key={rowIndex} className={cellClass}>
                {formatCell(row[columnIndex])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
