import { editor, Range } from "monaco-editor/editor/editor.api.js";
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import {
  delimitedTableLimits,
  parseDelimitedTable,
  replaceDelimitedCell,
  type DelimitedEditProblem,
  type DelimitedFormat,
  type DelimitedTableData,
  type DelimitedTableProblem,
} from "./delimitedTable.ts";
import {
  DelimitedTableGrid,
  delimitedCellLabel,
} from "./DelimitedTableGrid.tsx";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { editorAction, editorError } from "./editorStyles.ts";
import type { LineEndings } from "./lineEndings.ts";

type Snapshot = {
  model: editor.ITextModel;
  version: number;
  result: DelimitedTableData | { kind: DelimitedTableProblem };
};
type CellEdit = {
  row: number;
  column: number;
  value: string;
  opener: HTMLButtonElement;
  previewOnly: boolean;
};

const pendingMessage = () =>
  tr(
    "セルを確定するか、入力を取り消してください。",
    "Apply or cancel the cell input first.",
  );
const staleMessage = () =>
  tr(
    "本文の版が変わりました。入力をコピーしてから表を開き直してください。",
    "The text changed. Copy your input before reopening the table.",
  );

function problemMessage(problem: DelimitedEditProblem) {
  switch (problem) {
    case "invalid":
      return tr(
        "行ごとの列数または CSV の引用を確認してください。本文で修正してから開き直せます。",
        "Check the column counts or CSV quoting. Correct the text before reopening the table.",
      );
    case "limit": {
      const { bytes, rows, columns, cells } = delimitedTableLimits;
      return tr(
        `表の上限は本文 ${bytes / 1024} KiB、${rows} 行、${columns} 列、${cells} セルです。大きなファイルは本文で編集できます。`,
        `Table limits are ${bytes / 1024} KiB of text, ${rows} rows, ${columns} columns, and ${cells} cells. Use the text editor for larger files.`,
      );
    }
    case "lineEndings":
      return tr(
        "改行コードが混在するファイルや CR 単独のファイルは表で開けません。",
        "The table requires uniform LF or CRLF line endings.",
      );
    case "tsvSeparator":
      return tr(
        "TSV のセルにはタブや改行を入れられません。",
        "TSV cells cannot contain tabs or line breaks.",
      );
    case "tsvBom":
      return tr(
        "TSV の先頭セルは BOM と同じ文字で始められません。",
        "The first TSV cell cannot start with the BOM character.",
      );
    case "invalidInput":
      return tr(
        "セルの入力に保存できない文字があります。",
        "The cell contains characters that cannot be saved.",
      );
    case "shape":
      return tr(
        "行、列、末尾の改行を保てない入力です。",
        "This input would change the rows, columns, or final line break.",
      );
  }
}

export function DelimitedTableAction({
  editing,
  format,
  path,
  endings,
  waiting,
  readOnly,
  dirty,
  busy,
  error,
  currentBase,
  onPendingCell,
  save,
}: {
  editing: RefObject<editor.IStandaloneCodeEditor | null>;
  format: DelimitedFormat;
  path: string;
  endings: LineEndings;
  waiting: boolean;
  readOnly: boolean;
  dirty: boolean;
  busy: boolean;
  error: string;
  currentBase: () => boolean;
  onPendingCell: (pending: boolean) => void;
  save: () => void;
}) {
  const title = tr("表で編集", "Edit as table");
  const dismiss = useDismissFileActions();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [snapshotStale, setSnapshotStale] = useState(false);
  const [cell, setCell] = useState<CellEdit>();
  const [message, setMessage] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);

  const cellOpen = cell !== undefined;
  const editingCell = !!cell && !cell.previewOnly;
  useLayoutEffect(() => {
    if (cellOpen) input.current?.focus();
  }, [cellOpen]);

  useLayoutEffect(() => {
    if (!snapshot) return;
    const pane = editing.current;
    const invalidate = () => setSnapshotStale(true);
    const changes = [
      pane?.onDidChangeModel(invalidate),
      snapshot.model.onDidChangeContent(invalidate),
      snapshot.model.onWillDispose(invalidate),
    ];
    return () => {
      for (const change of changes) change?.dispose();
    };
  }, [editing, snapshot]);

  function open() {
    const pane = editing.current;
    const model = pane?.getModel();
    if (
      !pane ||
      !model ||
      waiting ||
      busy ||
      pane.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    const result =
      endings === "mixed" || endings === "CR"
        ? { kind: "lineEndings" as const }
        : parseDelimitedTable(model.getValue(), format);
    dismiss?.();
    setSnapshotStale(false);
    setSnapshot({ model, version: model.getVersionId(), result });
  }

  function requestClose() {
    if (composing.current) return;
    if (editingCell) {
      setMessage(pendingMessage());
      input.current?.focus();
      return;
    }
    flushSync(() => {
      setCell(undefined);
      setMessage("");
      setSnapshot(undefined);
    });
    editing.current?.focus();
  }

  function selectCell(row: number, column: number, opener: HTMLButtonElement) {
    if (editingCell) {
      setMessage(pendingMessage());
      input.current?.focus();
      return;
    }
    const result = snapshot?.result;
    const field =
      result?.kind === "table" ? result.rows[row]?.[column] : undefined;
    if (busy || !field) return;
    if (!readOnly) onPendingCell(true);
    setCell({
      row,
      column,
      value: field.value.replaceAll("\r\n", "\n"),
      opener,
      previewOnly: readOnly,
    });
    input.current?.focus();
    setMessage("");
  }

  function finishCell() {
    composing.current = false;
    if (editingCell) onPendingCell(false);
    cell?.opener.focus();
    setCell(undefined);
    setMessage("");
  }

  function currentSnapshotPane() {
    const pane = editing.current;
    if (
      !snapshot ||
      snapshotStale ||
      !pane ||
      pane.getModel() !== snapshot.model ||
      snapshot.model.isDisposed() ||
      snapshot.model.getVersionId() !== snapshot.version ||
      !currentBase()
    ) {
      setSnapshotStale(true);
      return;
    }
    return pane;
  }

  function currentPane() {
    const pane = currentSnapshotPane();
    if (!pane) {
      setMessage(staleMessage());
      return;
    }
    if (
      waiting ||
      busy ||
      readOnly ||
      pane.getOption(editor.EditorOption.readOnly)
    )
      return;
    return pane;
  }

  function applyCell() {
    if (
      !snapshot ||
      snapshot.result.kind !== "table" ||
      !cell ||
      cell.previewOnly ||
      composing.current
    )
      return;
    const pane = currentPane();
    if (!pane) return;
    const { model } = snapshot;
    const edit = replaceDelimitedCell(
      snapshot.result,
      cell.row,
      cell.column,
      cell.value,
      model.getEOL(),
    );
    if (edit.kind === "unchanged") {
      finishCell();
      return;
    }
    if (edit.kind !== "edit") {
      setMessage(problemMessage(edit.kind));
      input.current?.focus();
      return;
    }
    const range = Range.fromPositions(
      model.getPositionAt(edit.start),
      model.getPositionAt(edit.end),
    );
    if (
      !applyEditorEdits(pane, model, "delimitedTable", [
        { range, text: edit.text },
      ])
    ) {
      setMessage(staleMessage());
      return;
    }
    setSnapshotStale(false);
    setSnapshot({ model, version: model.getVersionId(), result: edit.table });
    finishCell();
  }

  function saveFromTable() {
    if (composing.current || snapshot?.result.kind !== "table") return;
    if (editingCell) {
      setMessage(pendingMessage());
      input.current?.focus();
    } else if (dirty && currentPane()) save();
  }

  function handleKey(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    const command =
      (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
    if (command && key === "s") {
      event.preventDefault();
      if (!event.repeat && !isCompositionKey(event.nativeEvent))
        saveFromTable();
    } else if (
      command &&
      key === "enter" &&
      editingCell &&
      !isCompositionKey(event.nativeEvent)
    ) {
      event.preventDefault();
      if (!event.repeat) applyCell();
    }
  }

  const label = cell && delimitedCellLabel(cell.row, cell.column);
  return (
    <>
      <button
        type="button"
        className={editorAction}
        disabled={waiting || busy}
        onClick={open}
      >
        {title}
      </button>
      {snapshot &&
        createPortal(
          <div role="presentation" onKeyDown={handleKey}>
            <Modal title={title} close={requestClose}>
              <section className="dialog relative flex max-h-[76dvh]! w-[min(58rem,calc(100vw-1.5rem))]! min-w-0 flex-col gap-3 overflow-auto p-3! text-sm sm:p-4!">
                <header className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="m-0 font-semibold">{title}</h2>
                    <p className="m-0 wrap-anywhere">{path}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <output className="text-xs text-grove-dim">
                      {readOnly
                        ? tr("読み取り専用", "Read only")
                        : editingCell
                          ? tr("セルの入力中", "Cell input pending")
                          : busy
                            ? tr("保存中…", "Saving…")
                            : dirty
                              ? tr("未保存", "Modified")
                              : tr("保存済み", "Saved")}
                    </output>
                    {!readOnly && snapshot.result.kind === "table" && (
                      <button
                        type="button"
                        disabled={(!dirty && !editingCell) || busy}
                        onClick={saveFromTable}
                      >
                        {tr("保存", "Save")}
                      </button>
                    )}
                    <button
                      type="button"
                      data-dialog-initial-focus
                      onClick={requestClose}
                    >
                      {tr("本文に戻る", "Back to text")}
                    </button>
                  </div>
                </header>
                {snapshot.result.kind === "table" ? (
                  <DelimitedTableGrid
                    table={snapshot.result}
                    cellOpen={cellOpen}
                    summaryStale={snapshotStale}
                    summaryPaused={waiting || busy}
                    checkSummarySnapshot={() =>
                      !composing.current && !!currentSnapshotPane()
                    }
                    onSelect={selectCell}
                  />
                ) : (
                  <p role="alert" className={editorError}>
                    {problemMessage(snapshot.result.kind)}
                  </p>
                )}
                {cell && (
                  <div className="grid shrink-0 gap-2 border-t border-grove-line pt-2">
                    <label className="grid gap-1 text-xs">
                      {label}
                      <textarea
                        ref={input}
                        rows={2}
                        aria-label={label}
                        value={cell.value}
                        readOnly={cell.previewOnly || readOnly}
                        className="min-h-13 w-full resize-y rounded border border-grove-line bg-grove-dark p-2 font-mono text-sm"
                        onCompositionStart={() => {
                          composing.current = true;
                        }}
                        onCompositionEnd={() => {
                          composing.current = false;
                        }}
                        onChange={(event) => {
                          setCell({
                            ...cell,
                            value: event.currentTarget.value,
                          });
                          setMessage("");
                        }}
                      />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {!cell.previewOnly && (
                        <button
                          type="button"
                          className="primary"
                          disabled={waiting || busy || readOnly}
                          onClick={applyCell}
                        >
                          {tr("確定", "Apply")}
                        </button>
                      )}
                      <button type="button" onClick={finishCell}>
                        {cell.previewOnly
                          ? tr("値を閉じる", "Close value")
                          : tr("取消", "Cancel")}
                      </button>
                    </div>
                  </div>
                )}
                {message && (
                  <p role="alert" className={editorError}>
                    {message}
                  </p>
                )}
                {error && (
                  <p role="alert" className={editorError}>
                    {error}
                  </p>
                )}
              </section>
            </Modal>
          </div>,
          document.body,
        )}
    </>
  );
}
