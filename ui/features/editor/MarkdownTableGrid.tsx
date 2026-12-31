import { useState, useRef } from "react";
import { isCompositionKey } from "../settings/keyboard.ts";
import { tr } from "../../shared/ja.ts";
import type { MarkdownTable } from "./markdownTableSource.ts";

const alignments = [
  { value: null, label: tr("指定なし", "Default") },
  { value: "left", label: tr("左揃え", "Left") },
  { value: "center", label: tr("中央揃え", "Center") },
  { value: "right", label: tr("右揃え", "Right") },
] as const;

// Keep the table keyboard-accessible without mounting an unbounded grid of inputs.
export const maxTableRows = 100;
export const maxTableColumns = 20;
type Operation = "insert" | "remove" | "earlier" | "later";
function adjust<T>(items: T[], index: number, operation: Operation, blank: T) {
  if (operation === "insert") return items.toSpliced(index + 1, 0, blank);
  if (operation === "remove") return items.toSpliced(index, 1);
  const offset = operation === "earlier" ? -1 : 1;
  return items.toSpliced(index, 1).toSpliced(index + offset, 0, items[index]);
}

export type TableDraft = MarkdownTable & {
  sourceRows: ({ index: number; moved: boolean } | null)[];
};
export function MarkdownTableGrid({
  table,
  change,
  initialRow,
  initialColumn,
}: {
  table: TableDraft;
  change: (next: TableDraft) => void;
  initialRow: number;
  initialColumn: number;
}) {
  const { rows, align } = table;
  const [active, setActive] = useState({
    row: initialRow,
    column: initialColumn,
  });
  const { row, column } = active;
  const grid = useRef<HTMLDivElement>(null);
  function focusCell(row: number, column: number) {
    setActive({ row, column });
    requestAnimationFrame(() =>
      grid.current
        ?.querySelector<HTMLInputElement>(
          `[data-table-cell="${row}-${column}"]`,
        )
        ?.focus(),
    );
  }
  function editRow(op: Operation) {
    const next = adjust(
      rows,
      row,
      op,
      align.map(() => ""),
    );
    const sourceRows = adjust(table.sourceRows, row, op, null);
    const source = table.sourceRows[row];
    if (source && (op === "earlier" || op === "later"))
      sourceRows[destination(row, op, next.length)] = {
        ...source,
        moved: true,
      };
    change({ rows: next, align, sourceRows });
    focusCell(destination(row, op, next.length), column);
  }
  function editColumn(op: Operation) {
    const next = adjust(align, column, op, null);
    change({
      ...table,
      align: next,
      rows: rows.map((values) => adjust(values, column, op, "")),
    });
    focusCell(row, destination(column, op, next.length));
  }
  return (
    <>
      <div
        className="max-h-[36vh] min-w-0 overflow-auto rounded border border-grove-line"
        ref={grid}
      >
        <table className="w-full border-collapse text-xs">
          <tbody>
            {rows.map((values, r) => (
              <tr
                key={r}
                className={r === 0 ? "sticky top-0 z-10 bg-grove-panel" : ""}
              >
                <th
                  scope="row"
                  className="sticky left-0 bg-grove-dark px-2 text-grove-dim"
                >
                  {r === 0 ? tr("見出し", "Header") : r}
                </th>
                {values.map((value, c) => (
                  <td key={c} className="min-w-28 border border-grove-line p-0">
                    <input
                      type="text"
                      className={`m-0! rounded-none! border-0! px-2! py-2! outline-offset-[-2px] focus:outline-2 focus:outline-grove-green ${r === 0 ? "bg-grove-sel! font-semibold" : ""}`}
                      style={{ textAlign: align[c] ?? "start" }}
                      data-table-cell={r + "-" + c}
                      data-dialog-initial-focus={
                        (r === initialRow && c === initialColumn) || undefined
                      }
                      aria-label={
                        r === 0
                          ? tr(`見出し ${c + 1}`, `Header ${c + 1}`)
                          : tr(
                              `${r} 行 ${c + 1} 列`,
                              `Row ${r} column ${c + 1}`,
                            )
                      }
                      value={value}
                      onFocus={() => setActive({ row: r, column: c })}
                      onKeyDown={(event) => {
                        if (
                          isCompositionKey(event.nativeEvent) ||
                          event.key !== "Enter"
                        )
                          return;
                        if (event.shiftKey && rows.length <= maxTableRows) {
                          event.preventDefault();
                          editRow("insert");
                        } else if (!event.shiftKey && r < rows.length - 1) {
                          event.preventDefault();
                          focusCell(r + 1, c);
                        }
                      }}
                      onPaste={(event) => {
                        const input = event.clipboardData.getData("text/plain");
                        if (/[\r\n]/.test(input)) {
                          event.preventDefault();
                          const field = event.currentTarget;
                          field.setRangeText(
                            input.replace(/\r\n?|\n/g, "<br>"),
                            field.selectionStart ?? 0,
                            field.selectionEnd ?? 0,
                            "end",
                          );
                          change({
                            ...table,
                            rows: rows.with(r, values.with(c, field.value)),
                          });
                        }
                      }}
                      onChange={(event) =>
                        change({
                          ...table,
                          rows: rows.with(
                            r,
                            values.with(c, event.target.value),
                          ),
                        })
                      }
                    />
                  </td>
                ))}
              </tr>
            ))}
            <tr>
              <th className="sticky left-0 bg-grove-dark px-1 text-grove-dim">
                {tr("配置", "Align")}
              </th>
              {align.map((a, c) => (
                <td key={c}>
                  <select
                    className="w-full max-w-none! p-1"
                    aria-label={tr(
                      `${c + 1} 列目の配置`,
                      `Column ${c + 1} alignment`,
                    )}
                    value={a ?? ""}
                    onFocus={() => setActive({ row, column: c })}
                    onChange={(event) => {
                      const next = alignments.find(
                        (option) => (option.value ?? "") === event.target.value,
                      );
                      if (next)
                        change({ ...table, align: align.with(c, next.value) });
                    }}
                  >
                    {alignments.map((option) => (
                      <option
                        key={option.value ?? ""}
                        value={option.value ?? ""}
                      >
                        {option.label}
                      </option>
                    ))}
                  </select>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="grid gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1">
          <span className="min-w-14 text-grove-dim">
            {row === 0
              ? tr("見出し", "Header")
              : tr(`${row} 行目`, `Row ${row}`)}
          </span>
          <button
            type="button"
            disabled={rows.length > maxTableRows}
            onClick={() => editRow("insert")}
          >
            {tr("下に行を追加", "Add row below")}
          </button>
          <button
            type="button"
            disabled={row < 2}
            onClick={() => editRow("earlier")}
          >
            {tr("行を上へ", "Move row up")}
          </button>
          <button
            type="button"
            disabled={row === 0 || row === rows.length - 1}
            onClick={() => editRow("later")}
          >
            {tr("行を下へ", "Move row down")}
          </button>
          <button
            type="button"
            disabled={!row}
            onClick={() => editRow("remove")}
          >
            {tr("行を削除", "Remove row")}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <span className="min-w-14 text-grove-dim">
            {tr(`${column + 1} 列目`, `Column ${column + 1}`)}
          </span>
          <button
            type="button"
            disabled={align.length >= maxTableColumns}
            onClick={() => editColumn("insert")}
          >
            {tr("右に列を追加", "Add column right")}
          </button>
          <button
            type="button"
            disabled={column === 0}
            onClick={() => editColumn("earlier")}
          >
            {tr("列を左へ", "Move column left")}
          </button>
          <button
            type="button"
            disabled={column === align.length - 1}
            onClick={() => editColumn("later")}
          >
            {tr("列を右へ", "Move column right")}
          </button>
          <button
            type="button"
            disabled={align.length === 1}
            onClick={() => editColumn("remove")}
          >
            {tr("列を削除", "Remove column")}
          </button>
        </div>
      </div>
    </>
  );
}

function destination(index: number, operation: Operation, length: number) {
  if (operation === "remove") return Math.min(index, length - 1);
  return operation === "earlier" ? index - 1 : index + 1;
}
