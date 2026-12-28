import { editor, type Selection } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { EditPreview } from "./EditPreview.tsx";
import { editorAction, editorError } from "./editorStyles.ts";
import { applyPreviewEdits } from "./formattingEdits.ts";
import type { SurroundMode } from "./surroundText.ts";

const title = tr("選択範囲を囲む", "Wrap selection");
const previewTitle = tr("囲み込みの差分", "Wrap selection preview");

export function SurroundStatements({
  path,
  language,
  available,
  diskText,
  editorRef,
}: {
  path: string;
  language: string;
  available: boolean;
  diskText: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const [target, setTarget] = useState<{
    model: editor.ITextModel;
    version: number;
    selection: Selection;
    multiple: boolean;
    diskText: string;
  }>();
  const [mode, setMode] = useState<SurroundMode>("if");
  const [inputs, setInputs] = useState({ if: "", finally: "" });
  const input = inputs[mode];
  const [proposal, setProposal] = useState<{
    source: string;
    replacement: string;
  }>();
  const [error, setError] = useState("");
  const composingInput = useRef(false);
  const activeReview = useRef<AbortController | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const latestEditor = useRef({ available, diskText });
  useLayoutEffect(() => {
    latestEditor.current = { available, diskText };
  }, [available, diskText]);
  useLayoutEffect(() => () => activeReview.current?.abort(), []);

  function close() {
    activeReview.current?.abort();
    activeReview.current = undefined;
    setLoading(false);
    composingInput.current = false;
    setTarget(undefined);
    setProposal(undefined);
    const pane = editorRef.current;
    requestAnimationFrame(() => {
      if (editorRef.current === pane) pane?.focus();
    });
  }

  function editorIsComposing() {
    return Boolean(
      editorRef.current?.getDomNode()?.closest("[data-editor-composing]"),
    );
  }

  function start() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    const selections = pane?.getSelections();
    const selection = selections?.[0];
    if (
      !available ||
      !model ||
      !selections ||
      !selection ||
      editorIsComposing()
    )
      return;
    setError("");
    setMode("if");
    setInputs({ if: "", finally: "" });
    setTarget({
      model,
      version: model.getVersionId(),
      selection,
      multiple: selections.length !== 1,
      diskText,
    });
  }

  function stillCurrent() {
    const pane = editorRef.current;
    const latest = latestEditor.current;
    if (!target || !pane || !latest.available || editorIsComposing())
      return false;
    const current = pane.getSelections();
    return (
      pane.getModel() === target.model &&
      !pane.getOption(editor.EditorOption.readOnly) &&
      target.model.getVersionId() === target.version &&
      target.diskText === latest.diskText &&
      current?.length === 1 &&
      target.selection.equalsSelection(current[0])
    );
  }

  function changed() {
    setProposal(undefined);
    setError(
      tr(
        "本文または選択範囲が変わりました。閉じてから選び直してください。",
        "The text or selection changed. Close this dialog and select the statements again.",
      ),
    );
  }

  function chooseMode(next: SurroundMode) {
    composingInput.current = false;
    setMode(next);
    setError("");
  }

  function changeInput(value: string) {
    setInputs((drafts) => ({ ...drafts, [mode]: value }));
    setError("");
  }

  async function review() {
    if (composingInput.current || !target) return;
    if (target.multiple || target.selection.isEmpty()) {
      setError(
        tr(
          "同じブロックにある完全な文を選択してください。",
          "Select complete statements from the same block.",
        ),
      );
      return;
    }
    if (!stillCurrent()) {
      changed();
      return;
    }
    activeReview.current?.abort();
    const load = new AbortController();
    activeReview.current = load;
    setLoading(true);
    try {
      const { surroundText } = await import("./surroundText.ts");
      if (load.signal.aborted) return;
      if (!stillCurrent()) {
        changed();
        return;
      }
      const { model, selection } = target;
      const source = model.getValue();
      const { insertSpaces, indentSize } = model.getOptions();
      const result = surroundText({
        source,
        start: model.getOffsetAt(selection.getStartPosition()),
        end: model.getOffsetAt(selection.getEndPosition()),
        path,
        mode,
        input,
        indent: insertSpaces ? " ".repeat(indentSize) : "\t",
        eol: model.getEOL(),
      });
      if (result.kind === "ready")
        setProposal({ source, replacement: result.replacement });
      else
        setError(
          {
            source: tr(
              "このファイルの構文を解析できません。エディターの診断を確認してください。",
              "Could not parse this file. Check the editor’s diagnostics.",
            ),
            selection: tr(
              "同じブロックにある完全な文を選択してください。",
              "Select complete statements from the same block.",
            ),
            sourceLimit: tr(
              "本文が 131,072 UTF-16 コード単位を超えています。",
              "The buffer exceeds 131,072 UTF-16 code units.",
            ),
            inputLimit: tr(
              "入力が 8,192 UTF-16 コード単位を超えています。短くしてから試してください。",
              "The input exceeds 8,192 UTF-16 code units. Shorten it and try again.",
            ),
            declaration: tr(
              "選択範囲に宣言が含まれます。宣言を外して選択してください。",
              "The selection contains a declaration. Select statements without the declaration.",
            ),
            directive: tr(
              "文の直前にある次行向けのコメントも選択してください。",
              "Include the directive comment before the selected statements.",
            ),
            trailingDirective: tr(
              "後続の文に対するコメントは、その文と一緒に選ぶか選択から外してください。",
              "Include the statement after the directive comment or leave the comment outside the selection.",
            ),
            fileDirective: tr(
              "ファイル全体への指示があるコメントを選択から外してください。",
              "Leave file-wide directive comments outside the selection.",
            ),
            input:
              mode === "if"
                ? tr(
                    "有効な条件式を入力してください。",
                    "Enter a valid condition.",
                  )
                : tr(
                    "有効な後処理の文を入力してください。",
                    "Enter valid cleanup statements.",
                  ),
          }[result.kind],
        );
    } catch {
      if (!load.signal.aborted)
        setError(
          tr(
            "囲むための解析を読み込めませんでした。もう一度お試しください。",
            "Could not load the parser. Try again.",
          ),
        );
    } finally {
      if (!load.signal.aborted) {
        activeReview.current = undefined;
        setLoading(false);
      }
    }
  }

  return (
    <>
      <button
        type="button"
        className={editorAction}
        aria-haspopup="dialog"
        disabled={!available}
        onPointerDown={(event) => {
          if (editorIsComposing()) event.preventDefault();
        }}
        onClick={start}
      >
        {title}
      </button>
      {target &&
        (proposal ? (
          <EditPreview
            title={previewTitle}
            beforeLabel={tr("適用前", "Before")}
            afterLabel={tr("適用後", "After")}
            path={path}
            language={language}
            editableSource={proposal.source}
            editableReplacement={proposal.replacement}
            close={() => setProposal(undefined)}
            apply={(edits) => {
              if (
                stillCurrent() &&
                applyPreviewEdits(
                  editorRef,
                  "grove.surroundStatements",
                  edits,
                  proposal.replacement,
                )
              )
                close();
              else changed();
            }}
          />
        ) : (
          <Modal title={title} close={close}>
            <section className="dialog w-[min(460px,calc(100vw-1.5rem))]! p-4!">
              <h3>{title}</h3>
              <label className="mt-3 grid gap-1">
                {tr("囲み方", "Wrap with")}
                <select
                  value={mode}
                  disabled={loading}
                  onChange={(event) =>
                    chooseMode(
                      event.target.value === "finally" ? "finally" : "if",
                    )
                  }
                >
                  <option value="if">if</option>
                  <option value="finally">try / finally</option>
                </select>
              </label>
              <label
                className="mt-3 grid gap-1"
                onCompositionStart={() => {
                  composingInput.current = true;
                }}
                onCompositionEnd={() => {
                  composingInput.current = false;
                }}
              >
                {mode === "if"
                  ? tr("条件式", "Condition")
                  : tr("後処理", "Cleanup")}
                {mode === "if" ? (
                  <input
                    value={input}
                    disabled={loading}
                    onChange={(event) => changeInput(event.target.value)}
                    className="font-mono"
                  />
                ) : (
                  <textarea
                    value={input}
                    disabled={loading}
                    onChange={(event) => changeInput(event.target.value)}
                    className="font-mono"
                    rows={3}
                  />
                )}
              </label>
              {error && (
                <p role="alert" className={editorError}>
                  {error}
                </p>
              )}
              <div className="bar mt-3 flex flex-wrap justify-end gap-2">
                <button type="button" onClick={close}>
                  {tr("キャンセル", "Cancel")}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={loading}
                  onClick={() => void review()}
                >
                  {loading
                    ? tr("差分を準備中…", "Preparing preview…")
                    : tr("差分を確認", "Review changes")}
                </button>
              </div>
            </section>
          </Modal>
        ))}
    </>
  );
}
