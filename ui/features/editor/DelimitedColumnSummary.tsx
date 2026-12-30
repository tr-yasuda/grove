import { useId, useMemo, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { DelimitedNumericSummary } from "./DelimitedNumericSummary.tsx";
import type { DelimitedTableData } from "./delimitedTable.ts";
import { DelimitedValueBreakdown } from "./DelimitedValueBreakdown.tsx";

const columnHeadingPreview = /^.{0,80}/su;

export function DelimitedColumnSummary({
  table,
  header,
  id,
  match,
  onLocate,
  onClearLocation,
}: {
  table: DelimitedTableData;
  header: boolean;
  id: string;
  match: { rows: readonly number[]; index: number } | undefined;
  onLocate: (column: number, rows: readonly number[], index: number) => void;
  onClearLocation: () => void;
}) {
  const [column, setColumn] = useState(0);
  const [numeric, setNumeric] = useState(false);
  const selectId = useId();
  const values = useMemo(
    () => table.rows.slice(Number(header)).map((row) => row[column].value),
    [table, header, column],
  );
  function selectMode(showNumbers: boolean) {
    if (numeric === showNumbers) return;
    onClearLocation();
    setNumeric(showNumbers);
  }

  return (
    <section
      id={id}
      aria-label={tr("列の集計", "Column summary")}
      className="grid min-w-0 shrink-0 grid-cols-1 gap-2 rounded border border-grove-line bg-grove-panel p-2 text-xs"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label
          className="grid min-w-0 max-w-full flex-[0_1_20rem] grid-cols-[auto_minmax(0,1fr)] items-center gap-2"
          htmlFor={selectId}
        >
          {tr("集計する列", "Column to summarize")}
          <select
            id={selectId}
            value={column}
            onChange={(event) => {
              onClearLocation();
              setColumn(Number(event.currentTarget.value));
            }}
            className="w-full min-w-0 max-w-full"
          >
            {table.rows[0].map(({ value }, index) => {
              const label = tr(`${index + 1} 列`, `Column ${index + 1}`);
              const preview = columnHeadingPreview.exec(value)?.[0] ?? "";
              const heading = preview.replace(/\r?\n/gu, "↵");
              const ellipsis = value.length > preview.length ? "…" : "";
              return (
                <option key={index} value={index}>
                  {header && value ? `${label} · ${heading}${ellipsis}` : label}
                </option>
              );
            })}
          </select>
        </label>
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            aria-pressed={!numeric}
            className="aria-pressed:border-grove-green! aria-pressed:bg-grove-sel!"
            onClick={() => selectMode(false)}
          >
            {tr("値の内訳", "Value breakdown")}
          </button>
          <button
            type="button"
            aria-pressed={numeric}
            className="aria-pressed:border-grove-green! aria-pressed:bg-grove-sel!"
            onClick={() => selectMode(true)}
          >
            {tr("数値の要約", "Numeric summary")}
          </button>
        </div>
      </div>
      {numeric ? (
        <div className="grid max-h-[30dvh] min-w-0 gap-2 overflow-auto">
          <DelimitedNumericSummary
            values={values}
            jumpToRows={(rows) => onLocate(column, rows, 0)}
          />
        </div>
      ) : (
        <DelimitedValueBreakdown
          key={`${Number(header)}:${column}`}
          values={values}
          jumpToRows={(rows) => onLocate(column, rows, 0)}
        />
      )}
      {match && match.rows.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <output>
            {tr(
              `一致 ${match.index + 1} / ${match.rows.length}`,
              `Match ${match.index + 1} / ${match.rows.length}`,
            )}
          </output>
          <button
            type="button"
            aria-keyshortcuts="Shift+F3"
            disabled={match.index === 0}
            onClick={() => onLocate(column, match.rows, match.index - 1)}
          >
            {tr("前の一致", "Previous match")}{" "}
            <kbd aria-hidden="true">Shift+F3</kbd>
          </button>
          <button
            type="button"
            aria-keyshortcuts="F3"
            disabled={match.index + 1 === match.rows.length}
            onClick={() => onLocate(column, match.rows, match.index + 1)}
          >
            {tr("次の一致", "Next match")} <kbd aria-hidden="true">F3</kbd>
          </button>
        </div>
      )}
    </section>
  );
}
