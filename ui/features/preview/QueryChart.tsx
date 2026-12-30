import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import { chartData, numericColumns, type ChartKind } from "./chartData.ts";
import type { QueryTable } from "./queryResult.ts";

const chartKinds: Record<ChartKind, readonly [string, string]> = {
  bar: ["棒", "Bar"],
  line: ["折れ線", "Line"],
  scatter: ["散布", "Scatter"],
};
const selectStyle =
  "mt-0.5 block w-full max-w-full rounded border border-[#40554a] bg-[#141b18] px-2 py-1";
const axisLabelStyle = "min-w-0 flex-[1_1_6rem] text-[12px]";
const scaleStyle = "text-[11px] leading-tight tabular-nums text-[#b1c2b8]";

export function QueryChart({
  table,
  onRevealRow,
}: {
  table: QueryTable;
  onRevealRow: (rowIndex: number) => void;
}) {
  const columns = numericColumns(table.rows);
  if (!columns.length)
    return (
      <p>
        {table.rows.length
          ? tr(
              "グラフに表示できる数値がありません。",
              "There are no finite numbers to plot.",
            )
          : tr("結果は0行です。", "The result has no rows.")}
      </p>
    );
  return (
    <ChartControls table={table} columns={columns} onRevealRow={onRevealRow} />
  );
}

function ChartControls({
  table,
  columns,
  onRevealRow,
}: {
  table: QueryTable;
  columns: number[];
  onRevealRow: (rowIndex: number) => void;
}) {
  const [kind, setKind] = useState<ChartKind>("bar");
  const [xColumn, setXColumn] = useState<number>();
  const [yColumn, setYColumn] = useState(columns[0]);
  const [selectedRow, setSelectedRow] = useState<number>();
  const data = chartData(table.rows, kind, xColumn, yColumn);
  const selected = data?.points.find((point) => point.rowIndex === selectedRow);
  const columnOptions = columns.map((column) => (
    <option key={column} value={column}>
      {column + 1}. {table.columns[column] || tr("名前なし", "Unnamed")}
    </option>
  ));

  return (
    <div
      data-query-chart=""
      className="space-y-2 rounded border border-[#40554a] bg-[#111814] p-2"
    >
      <div className="flex flex-wrap gap-2">
        <label className={axisLabelStyle}>
          {tr("種類", "Chart type")}
          <select
            className={selectStyle}
            value={kind}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value === "bar" || value === "line" || value === "scatter")
                setKind(value);
            }}
          >
            {Object.entries(chartKinds).map(([value, names]) => (
              <option key={value} value={value}>
                {tr(...names)}
              </option>
            ))}
          </select>
        </label>
        <label className={axisLabelStyle}>
          {tr("X軸", "X axis")}
          <select
            className={selectStyle}
            value={xColumn ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setXColumn(value === "" ? undefined : Number(value));
              setSelectedRow(undefined);
            }}
          >
            <option value="">{tr("行順", "Row order")}</option>
            {columnOptions}
          </select>
        </label>
        <label className={axisLabelStyle}>
          {tr("Y軸", "Y axis")}
          <select
            className={selectStyle}
            value={yColumn}
            onChange={(event) => {
              setYColumn(Number(event.currentTarget.value));
              setSelectedRow(undefined);
            }}
          >
            {columnOptions}
          </select>
        </label>
      </div>
      <output className={`${scaleStyle} block`}>
        {data
          ? tr(
              `${data.points.length} / ${table.rows.length} 行を表示`,
              `Plotting ${data.points.length} of ${table.rows.length} rows`,
            )
          : tr(
              "選んだ軸の両方に数値がある行はありません。",
              "No rows have finite numbers on both selected axes.",
            )}
      </output>
      {data && (
        <>
          <ChartPlot
            data={data}
            selectedRow={selectedRow}
            onSelect={setSelectedRow}
          />
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 grow basis-52 text-[12px]">
              {tr("グラフ上の行", "Plotted row")}
              <select
                className={selectStyle}
                value={selectedRow ?? ""}
                onChange={(event) =>
                  setSelectedRow(Number(event.currentTarget.value))
                }
              >
                <option value="" disabled>
                  {tr("行を選択", "Choose a row")}
                </option>
                {data.points.map((point) => (
                  <option key={point.rowIndex} value={point.rowIndex}>
                    {pointLabel(point)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="rounded border border-[#557463] px-2 py-1 text-[12px] enabled:hover:bg-[#26392e] disabled:opacity-50"
              disabled={selectedRow === undefined}
              onClick={() => {
                if (selectedRow !== undefined) onRevealRow(selectedRow);
              }}
            >
              {tr("結果行へ移動", "Go to result row")}
            </button>
          </div>
          {selected && (
            <p className={scaleStyle + " flex flex-wrap gap-x-3"}>
              <span>X {String(selected.x)}</span>
              <span>Y {String(selected.y)}</span>
            </p>
          )}
        </>
      )}
    </div>
  );
}

type PlotData = NonNullable<ReturnType<typeof chartData>>;

function pointLabel(point: PlotData["points"][number]) {
  return `${tr(`${point.rowIndex + 1} 行目`, `Row ${point.rowIndex + 1}`)} · X ${point.x} · Y ${point.y}`;
}

function ChartPlot({
  data,
  selectedRow,
  onSelect,
}: {
  data: PlotData;
  selectedRow: number | undefined;
  onSelect: (rowIndex: number) => void;
}) {
  const { points, lines, xRange, yRange, zero } = data;
  let barWidth: string | undefined;
  if (zero !== undefined) {
    const positions = [...new Set(points.map(({ left }) => left))].sort(
      (left, right) => left - right,
    );
    let gap = 1;
    for (let index = 1; index < positions.length; index++)
      gap = Math.min(gap, positions[index] - positions[index - 1]);
    barWidth = `clamp(2px, ${gap * 75}%, 20px)`;
  }
  return (
    <fieldset
      aria-label={tr("結果グラフ", "Result chart")}
      className="min-w-0 rounded border border-[#30453a] bg-[#0e1511] p-2"
    >
      <div className={`${scaleStyle} mb-1`}>Y {String(yRange.max)}</div>
      <div className="h-28 border-x border-y border-[#40554a] bg-[linear-gradient(to_top,#253a2f_1px,transparent_1px)] bg-size-[100%_25%] px-4 py-2">
        <div className="relative h-full">
          {zero !== undefined && (
            <div
              data-chart-baseline=""
              className="pointer-events-none absolute -inset-x-4 border-x-0 border-t border-b-0 border-dashed border-[#688474]"
              style={{ bottom: `${zero * 100}%` }}
            />
          )}
          {lines.length > 0 && (
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
            >
              {lines.map((points) => (
                <polyline
                  key={points[0].rowIndex}
                  points={points
                    .map(
                      ({ left, bottom }) =>
                        `${left * 100},${(1 - bottom) * 100}`,
                    )
                    .join(" ")}
                  vectorEffect="non-scaling-stroke"
                  stroke="#73c9a3"
                  strokeWidth={2}
                  fill="none"
                />
              ))}
            </svg>
          )}
          {points.map((point) => (
            <ChartMark
              key={point.rowIndex}
              point={point}
              zero={zero}
              barWidth={barWidth}
              selected={point.rowIndex === selectedRow}
              onSelect={onSelect}
            />
          ))}
        </div>
      </div>
      <div className={`${scaleStyle} mt-1`}>Y {String(yRange.min)}</div>
      <div className={`${scaleStyle} mt-1 flex justify-between gap-2`}>
        <span>X {String(xRange.min)}</span>
        <span className="text-right">X {String(xRange.max)}</span>
      </div>
    </fieldset>
  );
}

function ChartMark({
  point,
  zero,
  barWidth,
  selected,
  onSelect,
}: {
  point: PlotData["points"][number];
  zero: number | undefined;
  barWidth: string | undefined;
  selected: boolean;
  onSelect: (index: number) => void;
}) {
  const label = pointLabel(point);
  const zeroMark = point.y === 0 || point.y === 0n;
  const markStyle =
    zero === undefined
      ? `absolute bottom-0 left-0 size-3 -translate-x-1/2 translate-y-1/2 rounded-full border border-[#b0ecd1] bg-[#407f65] hover:bg-[#7ac5a4] ${selected ? "outline-2 outline-white" : ""}`
      : `peer absolute inset-x-0 h-full min-h-2 border-0 bg-transparent hover:bg-transparent ${point.y < 0 ? "top-0" : "bottom-0"} ${zeroMark ? "translate-y-1/2" : ""}`;
  return (
    <div
      className={`absolute -translate-x-1/2 hover:z-20 ${selected ? "z-10" : ""}`}
      style={{
        left: `${point.left * 100}%`,
        bottom: `${(zero ?? point.bottom) * 100}%`,
        transform:
          zero !== undefined && point.y < 0 ? "translateY(100%)" : undefined,
        minHeight: zero !== undefined && !zeroMark ? "2px" : undefined,
        width: barWidth,
        height:
          zero === undefined
            ? undefined
            : `${Math.abs(zero - point.bottom) * 100}%`,
      }}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={label}
        aria-pressed={selected}
        title={label}
        className={`${markStyle} p-0!`}
        onClick={() => onSelect(point.rowIndex)}
      />
      {zero !== undefined && (
        <span
          data-chart-bar=""
          aria-hidden="true"
          className={`pointer-events-none absolute ${zeroMark ? "inset-x-0 bottom-0 h-px translate-y-1/2 bg-[#b0ecd1]" : "inset-0 rounded-sm bg-[#407f65] ring-1 ring-[#b0ecd1] ring-inset"} ${selected ? "ring-2 ring-white ring-inset" : "peer-hover:bg-[#7ac5a4]"}`}
        />
      )}
    </div>
  );
}
