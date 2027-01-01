import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import type { SnapshotCell, SnapshotRows } from "./snapshotData.ts";
import type { SnapshotFilter } from "./snapshotFilter.ts";
import {
  SNAPSHOT_RECORD_PAGE_SIZE,
  type SnapshotRecordRequest,
  type SnapshotRecordResult,
} from "./snapshotRecord.ts";

type RecordState = SnapshotRecordResult | { kind: "timedOut" };

const ROW_DETAILS_TIMEOUT_MS = 8_000;

function previewField(cell: SnapshotCell) {
  if (cell === null) return { type: "null", value: null };
  // 一覧では整数・実数も文字列になるため、文字列から元の型を推測しない。
  if (typeof cell === "string") return { type: null, value: cell };
  return "bytes" in cell
    ? { type: "blob", value: `BLOB (${cell.bytes} B)` }
    : {
        type: "text",
        value: tr("不正な符号化の文字列", "Invalid text encoding"),
      };
}

export function SqliteRecord({
  bytes,
  tableIndex,
  filter,
  rows,
  onClose,
}: {
  bytes: ArrayBuffer;
  tableIndex: number;
  filter?: SnapshotFilter;
  rows: SnapshotRows;
  onClose: () => void;
}) {
  const title = tr("行の詳細", "Row details");
  const [rowIndex, setRowIndex] = useState(0);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const rowPicker = useRef<HTMLSelectElement>(null);
  const displayedRow = rows.rows[rowIndex];
  const selection = useMemo(
    () => ({
      bytes,
      tableIndex,
      filter,
      rowIndex,
      offset,
      displayedRow,
      attempt,
    }),
    [bytes, tableIndex, filter, rowIndex, offset, displayedRow, attempt],
  );
  const [response, setResponse] = useState<{
    selection: typeof selection;
    result: RecordState;
  }>();
  const result =
    response?.selection === selection ? response.result : undefined;

  function selectRow(index: number) {
    if (index === rowIndex || !rows.rows[index]) return;
    setRowIndex(index);
    setOffset(0);
    setTotal(0);
  }

  useLayoutEffect(() => {
    if (!selection.displayedRow) return;
    let worker: Worker | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(deadline);
      if (!worker) return;
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }
    function complete(reply: RecordState) {
      if (stopped) return;
      stop();
      if (reply.kind === "found") setTotal(reply.total);
      setResponse({ selection, result: reply });
    }
    queueMicrotask(() => {
      if (stopped) return;
      try {
        worker = new Worker(new URL("./record.worker.ts", import.meta.url), {
          type: "module",
        });
        deadline = setTimeout(
          () => complete({ kind: "timedOut" }),
          ROW_DETAILS_TIMEOUT_MS,
        );
        worker.onmessage = ({ data }: MessageEvent<SnapshotRecordResult>) =>
          complete(data);
        worker.onerror = () => complete({ kind: "failed" });
        worker.onmessageerror = () => complete({ kind: "failed" });
        const workerBytes = selection.bytes.slice(0);
        const request: SnapshotRecordRequest = {
          bytes: workerBytes,
          tableIndex: selection.tableIndex,
          filter: selection.filter,
          rowIndex: selection.rowIndex,
          offset: selection.offset,
        };
        worker.postMessage(request, [workerBytes]);
      } catch {
        complete({ kind: "failed" });
      }
    });
    return stop;
  }, [selection]);

  const loading = result === undefined && displayedRow !== undefined;
  const canPageBackward = !loading && offset > 0;
  const canPageForward =
    result?.kind === "found" && offset + SNAPSHOT_RECORD_PAGE_SIZE < total;

  const fields =
    result?.kind === "found"
      ? result.fields
      : result?.kind === "unsupported" && displayedRow
        ? displayedRow.map((cell, index) => ({
            label: rows.columns[index],
            ...previewField(cell),
            byteLength: null,
            truncated: false,
            encoding: null,
          }))
        : undefined;
  return (
    <Modal title={title} close={onClose}>
      <section className="dialog flex w-[min(720px,94vw)] min-w-0 flex-col gap-3 p-4 text-sm">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-base font-medium">{title}</h2>
          <button type="button" onClick={onClose}>
            {loading ? tr("中止", "Cancel") : tr("表に戻る", "Back to table")}
          </button>
        </header>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-28 gap-1">
            {tr("表示行", "Displayed row")}
            <select
              className="min-w-0 rounded border border-grove-line bg-[#17231c] p-1.5"
              ref={rowPicker}
              value={rowIndex}
              onChange={(event) => selectRow(Number(event.currentTarget.value))}
            >
              {rows.rows.map((_, index) => (
                <option key={index} value={index}>
                  {index + 1}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="aria-disabled:opacity-60"
            aria-disabled={rowIndex === 0}
            onClick={() => {
              if (rowIndex > 0) selectRow(rowIndex - 1);
            }}
          >
            {tr("前の行", "Previous row")}
          </button>
          <button
            type="button"
            className="aria-disabled:opacity-60"
            aria-disabled={rowIndex + 1 >= rows.rows.length}
            onClick={() => {
              if (rowIndex + 1 < rows.rows.length) selectRow(rowIndex + 1);
            }}
          >
            {tr("次の行", "Next row")}
          </button>
        </div>
        {total > SNAPSHOT_RECORD_PAGE_SIZE && (
          <nav
            className="flex flex-wrap items-center gap-2"
            aria-label={tr("列ページ", "Column pages")}
          >
            <button
              type="button"
              className="aria-disabled:opacity-60"
              aria-disabled={!canPageBackward}
              onClick={() => {
                if (canPageBackward)
                  setOffset(offset - SNAPSHOT_RECORD_PAGE_SIZE);
              }}
            >
              {tr("前の列ページ", "Previous column page")}
            </button>
            <button
              type="button"
              className="aria-disabled:opacity-60"
              aria-disabled={!canPageForward}
              onClick={() => {
                if (canPageForward)
                  setOffset(offset + SNAPSHOT_RECORD_PAGE_SIZE);
              }}
            >
              {tr("次の列ページ", "Next column page")}
            </button>
            {result?.kind === "found" && (
              <output>
                {tr(
                  `全${total}列のうち${offset + 1}〜${offset + result.fields.length}列目`,
                  `Columns ${offset + 1}–${offset + result.fields.length} of ${total}`,
                )}
              </output>
            )}
          </nav>
        )}
        {loading && (
          <output>{tr("行の詳細を読み取り中…", "Reading row details…")}</output>
        )}
        {(result?.kind === "failed" || result?.kind === "timedOut") && (
          <>
            <p role="alert" className="m-0">
              {result.kind === "timedOut"
                ? tr(
                    "行の読み取りが時間内に終わりませんでした。",
                    "Reading the row timed out.",
                  )
                : tr(
                    "行の詳細を読み取れませんでした。",
                    "Could not read the row details.",
                  )}
            </p>
            <button
              type="button"
              className="self-start"
              onClick={() => {
                rowPicker.current?.focus();
                setAttempt(attempt + 1);
              }}
            >
              {tr("再試行", "Try again")}
            </button>
          </>
        )}
        {result?.kind === "unsupported" && (
          <output className="m-0">
            {tr(
              "同じ行を照合できないため、一覧で表示した列と値だけを表示します。一覧から格納型が分からない場合は「—」で示します。",
              "This row could not be identified reliably. Only the preview columns and values are shown. A dash (—) indicates an unknown storage class.",
            )}
          </output>
        )}
        {result?.kind === "found" && (
          <p className="m-0 text-[#a4b4aa]">
            {tr(
              "仮想の生成列は表示しません。",
              "Virtual generated columns are omitted.",
            )}
          </p>
        )}
        {fields && (
          <table className="w-full table-fixed border-collapse text-left">
            <thead className="bg-[#1d2b23]">
              <tr>
                <th scope="col" className="w-1/4 p-2">
                  {tr("列", "Column")}
                </th>
                <th scope="col" className="w-1/5 p-2">
                  {tr("格納型", "Storage class")}
                </th>
                <th scope="col" className="p-2">
                  {tr("値", "Value")}
                </th>
              </tr>
            </thead>
            <tbody>
              {fields.map((field, index) => (
                <tr
                  key={index}
                  className="border-b border-grove-line align-top even:bg-[#1b231e]"
                >
                  <th scope="row" className="p-2 wrap-anywhere">
                    <bdi>{field.label}</bdi>
                  </th>
                  <td className="p-2 wrap-anywhere">
                    {field.type?.toUpperCase() ?? "—"}
                  </td>
                  <td className="p-2 whitespace-pre-wrap wrap-anywhere">
                    <bdi>{field.value?.replaceAll("\0", "\\0") ?? "NULL"}</bdi>
                    {field.byteLength !== null && (
                      <span className="mt-1 block text-xs text-[#a4b4aa]">
                        {field.byteLength} B
                        {field.encoding === "hex" &&
                          ` · ${tr("16進数", "Hexadecimal")}`}
                        {field.truncated &&
                          ` · ${tr("続きは省略", "Remainder omitted")}`}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </Modal>
  );
}
