import { type editor } from "monaco-editor/editor/editor.api.js";
import { useState, type RefObject } from "react";
import { tableEdits } from "./markdownTableEdits.ts";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits, editsProduceText } from "./applyEditorEdits.ts";
import {
  openMarkdownTable,
  editMarkdownTable,
} from "./markdownTableDocument.ts";
import {
  MarkdownTableGrid,
  type TableDraft,
  maxTableRows,
  maxTableColumns,
} from "./MarkdownTableGrid.tsx";
import {
  serializeMarkdownTable,
  type MarkdownTable,
} from "./markdownTableSource.ts";

export type TableSource = {
  path: string;
  session: string;
  model: editor.ITextModel;
  line: number;
  column: number;
  version: number;
  text: string;
};

// Opening and verifying the surrounding Markdown each require a full synchronous parse.
const maxDocumentLength = 512 * 1024;
function validateTableSize(table: MarkdownTable) {
  let length = 0;
  for (const row of table.rows)
    for (const value of row) {
      length += value.length;
      if (length > maxDocumentLength) throw Error("size");
    }
}
function reason(error: unknown) {
  switch (error instanceof Error ? error.message : "") {
    case "position":
      return tr(
        "段落間の空行か、本文直下の表にカーソルを置いてください。",
        "Move the cursor to a blank line between blocks or into a top-level table.",
      );
    case "pipe":
      return tr(
        "セル内の | は \\| と入力してください。",
        "Use \\| for a pipe inside a cell.",
      );
    case "size":
      return tr(
        "本文は524,288 UTF-16 コード単位、表は見出しを除く100行・20列までです。",
        "Use up to 524,288 UTF-16 code units, 100 body rows and 20 columns.",
      );
    default:
      return tr(
        "表の内容を保てません。各行の区切り、列数、セルの前後の空白を確認してください。",
        "Check the row separators, column counts and spaces at the edges of each cell.",
      );
  }
}
function prepare({ text, line, column }: TableSource) {
  try {
    if (text.length > maxDocumentLength) throw Error("size");
    const target = openMarkdownTable(text, line);
    const table: MarkdownTable = target.table ?? {
      rows: [
        ["", ""],
        ["", ""],
        ["", ""],
      ],
      align: [null, null],
    };
    if (
      table.rows.length > maxTableRows + 1 ||
      table.align.length > maxTableColumns
    )
      throw Error("size");
    const relative = line - text.slice(0, target.from).split("\n").length;
    const prefix =
      target.original?.split("\n")[relative]?.slice(0, column - 1) ?? "";
    const pipes = prefix.replace(/\\./g, "").split("|").length - 1;
    const initialColumn = Math.max(
      0,
      Math.min(
        table.align.length - 1,
        pipes - (prefix.trimStart().startsWith("|") ? 1 : 0),
      ),
    );
    return {
      target,
      table: {
        ...table,
        sourceRows: table.rows.map((_, index) => ({ index, moved: false })),
      },
      initialColumn,
      initialRow: Math.max(0, relative - 1),
    };
  } catch (error) {
    return { issue: reason(error) };
  }
}

export default function MarkdownTableDialog({
  title,
  source,
  editing,
  available,
  onPending,
  close: dismiss,
}: {
  title: string;
  source: TableSource;
  editing: RefObject<editor.ICodeEditor | null>;
  available: boolean;
  onPending: (pending: boolean) => void;
  close: () => void;
}) {
  const [{ target, table: original, initialRow, initialColumn, issue }] =
    useState(() => prepare(source));
  const [table, setTable] = useState<TableDraft | undefined>(original);
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  const [preview, setPreview] = useState<string>();
  const dirty = table !== original;
  function close() {
    if (dirty) onPending(false);
    dismiss();
  }
  function cancel() {
    if (dirty) setDiscard(!discard);
    else close();
  }
  function apply() {
    if (!table || !target) return;
    const { model, version, text } = source;
    const pane = editing.current;
    if (
      !available ||
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      version !== model.getVersionId() ||
      text !== model.getValue()
    ) {
      setError(
        tr(
          "本文が変わりました。入力をコピーして表を開き直してください。",
          "The document changed. Copy your input and reopen the table.",
        ),
      );
      return;
    }
    try {
      validateTableSize(table);
      const edit = editMarkdownTable(target, table);
      if (edit.text.length > maxDocumentLength) throw Error("size");
      if (edit.text === text) return close();
      const edits = tableEdits(model, edit, table.sourceRows);
      if (
        !editsProduceText(model, edits, edit.text) ||
        !applyEditorEdits(pane, model, "markdown-table", edits)
      ) {
        setError(
          tr("表を反映できませんでした。", "Could not apply the table."),
        );
        return;
      }
    } catch (error) {
      setError(reason(error));
      return;
    }
    close();
  }
  return (
    <Modal title={title} close={cancel}>
      <section className="dialog relative grid w-[min(760px,calc(100vw-1.5rem))]! max-h-[90vh]! grid-cols-1 gap-3 p-4! text-sm">
        <header>
          <h3 className="mb-1!">{title}</h3>
          <p className="m-0 wrap-anywhere">
            {source.path}{" "}
            {table &&
              tr(
                `· 本文 ${table.rows.length - 1} 行 × ${table.align.length} 列`,
                `· ${table.rows.length - 1} body rows × ${table.align.length} columns`,
              )}
          </p>
        </header>
        {target && table && (
          <>
            <MarkdownTableGrid
              table={table}
              initialRow={initialRow}
              initialColumn={initialColumn}
              change={(next) => {
                if (!dirty) onPending(true);
                setTable(next);
                setPreview(undefined);
                setError("");
                setDiscard(false);
              }}
            />
            <p className="m-0">
              {tr(
                "Tab で次のセルへ、Shift+Enter で下に行を追加します。セル内の | は \\| と入力します。",
                "Tab moves to the next cell. Shift+Enter adds a row below. Use \\| for a pipe.",
              )}
            </p>
            <div>
              <button
                type="button"
                aria-expanded={preview !== undefined}
                onClick={() => {
                  if (preview !== undefined) {
                    setPreview(undefined);
                    return;
                  }
                  try {
                    validateTableSize(table);
                    setPreview(serializeMarkdownTable(table, target.original));
                  } catch (error) {
                    setError(reason(error));
                  }
                }}
              >
                {tr("Markdown を確認", "Review Markdown")}
              </button>
              {preview !== undefined && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {target.original !== undefined && (
                    <div className="min-w-0">
                      <p>{tr("現在の表", "Current table")}</p>
                      <pre className="max-h-40 overflow-auto">
                        {target.original}
                      </pre>
                    </div>
                  )}
                  <div className="min-w-0">
                    <p>{tr("反映後の表", "New table")}</p>
                    <pre className="max-h-40 overflow-auto">{preview}</pre>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
        {(issue || error) && (
          <p className="m-0" role="alert">
            {issue || error}
          </p>
        )}
        {discard ? (
          <footer className="flex flex-wrap items-center justify-end gap-2">
            <span>
              {tr("未反映の入力を破棄しますか？", "Discard unapplied changes?")}
            </span>
            <button type="button" onClick={() => setDiscard(false)}>
              {tr("編集を続ける", "Keep editing")}
            </button>
            <button type="button" onClick={close}>
              {tr("破棄", "Discard")}
            </button>
          </footer>
        ) : (
          <footer className="flex justify-end gap-2">
            <button type="button" onClick={cancel}>
              {tr("キャンセル", "Cancel")}
            </button>
            {target && (
              <button
                type="button"
                disabled={!available || (target.table && !dirty)}
                className="primary"
                onClick={apply}
              >
                {target.table ? tr("更新", "Update") : tr("挿入", "Insert")}
              </button>
            )}
          </footer>
        )}
      </section>
    </Modal>
  );
}
