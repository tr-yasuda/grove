import { editor, type Selection } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { EditPreview } from "./EditPreview.tsx";
import { editorAction, editorError } from "./editorStyles.ts";
import { applyPreviewEdits } from "./formattingEdits.ts";

type SelectionTarget = {
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  diskText: string;
};

type Dialog =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "preview";
      target: SelectionTarget;
      source: string;
      replacement: string;
    };

export function JoinNestedIf({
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
  const [dialog, setDialog] = useState<Dialog>();
  const request = useRef<AbortController | undefined>(undefined);
  const latest = useRef({ available, diskText });
  const title = tr("入れ子の if をまとめる", "Join nested if");
  useLayoutEffect(() => {
    latest.current = { available, diskText };
  }, [available, diskText]);
  useLayoutEffect(() => () => request.current?.abort(), []);

  function editorIsComposing() {
    return Boolean(
      editorRef.current?.getDomNode()?.closest("[data-editor-composing]"),
    );
  }

  function close() {
    request.current?.abort();
    request.current = undefined;
    setDialog(undefined);
    const pane = editorRef.current;
    requestAnimationFrame(() => {
      if (editorRef.current === pane) pane?.focus();
    });
  }

  function stillCurrent(target: SelectionTarget) {
    const pane = editorRef.current;
    const selections = pane?.getSelections();
    return (
      latest.current.available &&
      latest.current.diskText === target.diskText &&
      pane?.getModel() === target.model &&
      !pane.getOption(editor.EditorOption.readOnly) &&
      !editorIsComposing() &&
      target.model.getVersionId() === target.version &&
      selections?.length === 1 &&
      target.selection.equalsSelection(selections[0])
    );
  }

  function fail(message: string) {
    setDialog({ kind: "error", message });
  }

  function changed() {
    fail(
      tr(
        "本文または選択範囲が変わりました。閉じてから選び直してください。",
        "The text or selection changed. Close this dialog and select the statement again.",
      ),
    );
  }

  async function start() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (!available || !pane || !model || editorIsComposing()) return;
    const selections = pane.getSelections();
    const selection = selections?.[0];
    const invalidSelection = tr(
      "内側に if だけがある外側の if 文を、先頭から閉じ波括弧まで選んでください。両方の if に波括弧が必要です。else がある場合はまとめられません。",
      "Select the entire outer if containing a single inner if. Both statements need braces and must have no else.",
    );
    if (selections?.length !== 1 || !selection || selection.isEmpty()) {
      fail(invalidSelection);
      return;
    }
    const target = {
      model,
      version: model.getVersionId(),
      selection,
      diskText,
    };
    const pending = new AbortController();
    request.current?.abort();
    request.current = pending;
    setDialog({ kind: "loading" });
    try {
      const { joinIfText } = await import("./joinIfText.ts");
      if (pending.signal.aborted) return;
      if (!stillCurrent(target)) {
        changed();
        return;
      }
      const source = model.getValue();
      const result = joinIfText(
        source,
        path,
        model.getOffsetAt(selection.getStartPosition()),
        model.getOffsetAt(selection.getEndPosition()),
      );
      if (result.kind === "ready") {
        setDialog({
          kind: "preview",
          target,
          source,
          replacement: result.replacement,
        });
        return;
      }
      fail(
        {
          syntax: tr(
            "このファイルの構文を解析できません。エディターの診断を確認してください。",
            "Could not parse this file. Check the editor’s diagnostics.",
          ),
          sourceLimit: tr(
            "本文が 131,072 UTF-16 コード単位を超えています。",
            "The buffer exceeds 131,072 UTF-16 code units.",
          ),
          comment: tr(
            "コメントが消えるか、指示が別の行にかかるためまとめられません。コメントの対象を確かめて手動で編集してください。",
            "Joining would remove a comment or change a directive’s target. Check the comment and edit the statement manually.",
          ),
          selection: invalidSelection,
        }[result.kind],
      );
    } catch {
      if (!pending.signal.aborted)
        fail(
          tr(
            "構文解析を読み込めませんでした。もう一度試してください。",
            "Could not load the parser. Try again.",
          ),
        );
    } finally {
      if (request.current === pending) request.current = undefined;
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
        onClick={() => void start()}
      >
        {title}
      </button>
      {dialog?.kind === "preview" ? (
        <EditPreview
          title={tr("条件をまとめる差分", "Join conditions preview")}
          beforeLabel={tr("適用前", "Before")}
          afterLabel={tr("適用後", "After")}
          path={path}
          language={language}
          editableSource={dialog.source}
          editableReplacement={dialog.replacement}
          revealFirstChange
          close={close}
          apply={(edits) => {
            if (
              stillCurrent(dialog.target) &&
              applyPreviewEdits(
                editorRef,
                "grove.joinNestedIf",
                edits,
                dialog.replacement,
              )
            )
              setDialog(undefined);
            else changed();
          }}
        />
      ) : (
        dialog && (
          <Modal title={title} close={close}>
            <section className="dialog w-[min(460px,calc(100vw-1.5rem))]! p-4!">
              <h3>{title}</h3>
              {dialog.kind === "loading" ? (
                <output>
                  {tr("選択範囲を解析中…", "Analyzing selection…")}
                </output>
              ) : (
                <p role="alert" className={editorError}>
                  {dialog.message}
                </p>
              )}
              <div className="bar mt-3 justify-end">
                <button type="button" onClick={close}>
                  {dialog.kind === "loading"
                    ? tr("キャンセル", "Cancel")
                    : tr("エディターに戻る", "Back to editor")}
                </button>
              </div>
            </section>
          </Modal>
        )
      )}
    </>
  );
}
