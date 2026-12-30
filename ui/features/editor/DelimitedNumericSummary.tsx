import { useMemo } from "react";
import { tr } from "../../shared/ja.ts";
import { decimalSummary, decimalSummaryMaxDigits } from "./decimalSummary.ts";

export function DelimitedNumericSummary({
  values,
  jumpToRows,
}: {
  values: readonly string[];
  jumpToRows: (rows: readonly number[]) => void;
}) {
  const summary = useMemo(() => decimalSummary(values), [values]);
  const counts = [
    { label: tr("数値", "Numeric"), rows: summary.numericRows },
    { label: tr("空欄", "Empty"), rows: summary.emptyRows },
    { label: tr("対象外", "Excluded"), rows: summary.excludedRows },
  ];
  const statistics = [
    { label: tr("合計", "Sum"), value: summary.sum },
    { label: tr("平均", "Average"), value: summary.average },
    {
      label: tr("最小", "Minimum"),
      value: summary.minimum,
      rows: summary.minimumRows,
    },
    {
      label: tr("最大", "Maximum"),
      value: summary.maximum,
      rows: summary.maximumRows,
    },
  ];

  function sourceButton(label: string, rows: readonly number[]) {
    return (
      <button
        type="button"
        aria-label={tr(
          `${label}に該当する行へ`,
          `Go to ${label.toLowerCase()} rows`,
        )}
        onClick={() => jumpToRows(rows)}
      >
        {tr("元の行へ", "Go to row")}
      </button>
    );
  }

  return (
    <>
      <p className="m-0">
        {tr(
          `数値は符号付きの整数または小数で、整数部は必須です。小数点の後にも数字が必要です。空白や指数表記は対象外で、数字は ${decimalSummaryMaxDigits} 桁までです。`,
          `Numbers can have a sign and up to ${decimalSummaryMaxDigits} digits. A decimal point requires digits on both sides. Spaces and exponents are excluded.`,
        )}
      </p>
      <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {counts.map(({ label, rows }) => (
          <div key={label} className="flex flex-wrap items-baseline gap-2">
            <dt className="text-grove-dim">{label}</dt>
            <dd className="m-0 font-mono">{rows.length}</dd>
            {rows.length > 0 && (
              <dd className="m-0">{sourceButton(label, rows)}</dd>
            )}
          </div>
        ))}
      </dl>
      <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {statistics.map(({ label, value, rows }) => (
          <div
            key={label}
            className="grid min-w-0 content-start gap-1 border-t border-grove-line pt-1"
          >
            <dt className="text-grove-dim">{label}</dt>
            <dd className="m-0 font-mono wrap-anywhere">{value}</dd>
            {!!rows?.length && (
              <dd className="m-0">{sourceButton(label, rows)}</dd>
            )}
          </div>
        ))}
      </dl>
    </>
  );
}
