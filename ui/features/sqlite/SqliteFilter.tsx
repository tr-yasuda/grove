import { useId, useState } from "react";
import { tr } from "../../shared/ja.ts";
import {
  parseSnapshotFilterValue,
  snapshotFilterTypes,
  type SnapshotFilter,
  type SnapshotFilterType,
} from "./snapshotFilter.ts";

const fieldClass =
  "block w-full min-w-0 max-w-full rounded border border-[#344a3b] bg-[#1d2b23] px-1.5 py-1";
const buttonClass = "aria-disabled:opacity-50";
const MAX_FILTER_DISPLAY_CHARS = 80;

function filterTypeLabel(type: SnapshotFilterType) {
  switch (type) {
    case "text":
      return tr("文字列 (TEXT)", "TEXT");
    case "integer":
      return tr("整数 (INTEGER)", "INTEGER");
    case "real":
      return tr("実数 (REAL)", "REAL");
    case "null":
      return "NULL";
  }
}

function describeFilter(column: string, filter: SnapshotFilter) {
  if (filter.type === "null") return `${column} IS NULL`;
  const omitted = filter.value.length > MAX_FILTER_DISPLAY_CHARS;
  const text = omitted
    ? filter.value
        .slice(0, MAX_FILTER_DISPLAY_CHARS)
        .replace(/[\uD800-\uDBFF]$/u, "")
    : filter.value;
  return `${column} = ${filterTypeLabel(filter.type)} ${JSON.stringify(text)}${omitted ? "…" : ""}`;
}

type FilterInputError = "lineBreak" | "json" | "value";

function readJsonText(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function filterInputError(error: FilterInputError, type: SnapshotFilterType) {
  if (error === "lineBreak")
    return tr(
      "改行を含む値は JSON 文字列で指定してください。",
      "Use a JSON string for values containing line breaks.",
    );
  if (error === "json")
    return tr("JSON 文字列を入力してください。", "Enter a JSON string.");
  if (type === "integer")
    return tr(
      "64 ビットの符号付き整数を10進数で入力してください。",
      "Enter a signed 64-bit integer in decimal.",
    );
  if (type === "real")
    return tr(
      "SQLite の実数を入力してください。",
      "Enter a SQLite real number.",
    );
  return tr(
    "SQLite で照合できる文字列を入力してください。",
    "Enter text that SQLite can compare.",
  );
}

export function SqliteFilter({
  columns,
  applied,
  canClear,
  busy,
  onChange,
}: {
  columns: string[];
  applied: SnapshotFilter | undefined;
  canClear: boolean;
  busy: boolean;
  onChange: (filter: SnapshotFilter | undefined) => void;
}) {
  const [column, setColumn] = useState(0);
  const [type, setType] = useState<SnapshotFilterType>("text");
  const [value, setValue] = useState("");
  const [textAsJson, setTextAsJson] = useState(false);
  const [inputError, setInputError] = useState<FilterInputError>();
  const errorId = useId();

  return (
    <details className="shrink-0 rounded border border-[#2a4033] px-2 py-1">
      <summary className="cursor-pointer">
        {tr("行を絞り込む", "Filter rows")}
      </summary>
      <form
        className="mt-2 flex flex-wrap items-end gap-x-2 gap-y-1 text-xs"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          let filterValue = value;
          if (type === "text") {
            if (textAsJson) {
              const parsed = readJsonText(value);
              if (parsed === undefined) {
                setInputError("json");
                return;
              }
              filterValue = parsed;
            } else if (/[\r\n]/u.test(value)) {
              // A textarea normalizes pasted CR and CRLF to LF.
              setInputError("lineBreak");
              return;
            }
          }
          const filter: SnapshotFilter =
            type === "null"
              ? { column, type }
              : { column, type, value: filterValue };
          if (!parseSnapshotFilterValue(filter)) {
            setInputError("value");
            return;
          }
          setInputError(undefined);
          onChange(filter);
        }}
      >
        <label className="min-w-0 grow basis-28">
          {tr("列", "Column")}
          <select
            className={fieldClass}
            disabled={busy}
            value={column}
            onChange={(event) => setColumn(Number(event.target.value))}
          >
            {columns.map((label, index) => (
              <option key={index} value={index}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0 grow basis-28">
          {tr("型", "Value type")}
          <select
            className={fieldClass}
            disabled={busy}
            value={type}
            onChange={(event) => {
              const selected = snapshotFilterTypes.find(
                (candidate) => candidate === event.target.value,
              );
              if (selected) {
                setType(selected);
                setInputError(undefined);
              }
            }}
          >
            {snapshotFilterTypes.map((choice) => (
              <option key={choice} value={choice}>
                {filterTypeLabel(choice)}
              </option>
            ))}
            <option value="blob" disabled>
              {tr("BLOB（未対応）", "BLOB (unavailable)")}
            </option>
          </select>
        </label>
        {type === "text" && (
          <label className="flex basis-full items-center gap-1.5">
            <input
              type="checkbox"
              disabled={busy}
              checked={textAsJson}
              onChange={(event) => {
                setTextAsJson(event.target.checked);
                setInputError(undefined);
              }}
            />
            {tr("JSON 文字列", "JSON string")}
          </label>
        )}
        {type === "text" && textAsJson && (
          <p className="m-0 basis-full text-[#a4b4aa]">
            {tr(
              '二重引用符で囲み、改行を指定します。例 "1行目\\r\\n2行目"',
              'Use quotes and escapes. Example "first\\r\\nsecond"',
            )}
          </p>
        )}
        {type !== "null" && (
          <label className="min-w-0 grow basis-full">
            {tr("値", "Value")}
            <textarea
              className={fieldClass}
              rows={1}
              disabled={busy}
              value={value}
              aria-invalid={inputError !== undefined}
              aria-describedby={inputError ? errorId : undefined}
              onChange={(event) => {
                setValue(event.target.value);
                setInputError(undefined);
              }}
            />
          </label>
        )}
        {inputError && (
          <p id={errorId} role="alert" className="m-0 basis-full">
            {filterInputError(inputError, type)}
          </p>
        )}
        <button type="submit" aria-disabled={busy} className={buttonClass}>
          {tr("絞り込む", "Apply filter")}
        </button>
        <button
          type="button"
          aria-disabled={busy || !canClear}
          className={buttonClass}
          onClick={() => {
            if (busy || !canClear) return;
            setColumn(0);
            setType("text");
            setValue("");
            setTextAsJson(false);
            setInputError(undefined);
            onChange(undefined);
          }}
        >
          {tr("解除", "Clear filter")}
        </button>
      </form>
      {applied && !busy && (
        <p className="m-0 text-xs wrap-anywhere text-[#a4b4aa]">
          {tr("適用中", "Active filter")}{" "}
          <bdi>{describeFilter(columns[applied.column], applied)}</bdi>
        </p>
      )}
    </details>
  );
}
