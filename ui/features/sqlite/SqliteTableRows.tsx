import type { Ref } from "react";
import { ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type { SnapshotCell, SnapshotRows } from "./snapshotData.ts";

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

export function SqliteTableRows({
  table,
  filtered = false,
  onOpenParent,
  status,
  scrollContainer,
}: {
  table: SnapshotRows;
  status?: string;
  scrollContainer?: Ref<HTMLElement>;
  filtered?: boolean;
  onOpenParent?: (rowIndex: number) => void;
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
        className="min-h-24 overflow-auto rounded border border-[#2a4033]"
      >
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
                    <button
                      type="button"
                      title={tr("参照先の行", "Referenced row")}
                      aria-label={tr("参照先の行", "Referenced row")}
                      className="px-1.5! py-0.5! text-[#b4dfbc]"
                      onClick={() => onOpenParent(index)}
                    >
                      <ChevronRight aria-hidden="true" />
                    </button>
                  </th>
                )}
                {row.map((cell, position) => (
                  <td
                    key={position}
                    className="max-w-[16rem] border-b border-[#29362d] px-2 py-1 whitespace-pre-wrap wrap-anywhere select-text"
                  >
                    {formatCell(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
