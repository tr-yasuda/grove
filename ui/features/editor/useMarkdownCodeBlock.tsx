import { withLineWrapping } from "./lineBookmarkTracker.ts";
import { editor, Range, Selection } from "monaco-editor/editor/editor.api.js";
import { useState, useLayoutEffect } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import {
  useMarkdownCursorAction,
  type CursorDialogProps,
} from "./useMarkdownCursorAction.tsx";
import { previewMarkdownEdit } from "./previewMarkdownEdit.ts";
import BlockWorker from "./markdownCodeBlock.worker.ts?worker";
import type {
  CodeBlockRequest,
  CodeBlockResult,
} from "./markdownCodeBlockRequest.ts";

const title = tr("コードブロックを作成", "Create code block");
const outside = tr(
  "文書直下の段落全体を選ぶか、空行にカーソルを1つ置いてください。前後の書式が変わる場合は作成できません。",
  "Select whole top-level paragraphs or place one cursor on a blank line. Surrounding formatting must stay intact.",
);
export function useMarkdownCodeBlock(
  session: string,
  path: string,
  available: boolean,
  editing: CursorDialogProps["editing"],
) {
  return useMarkdownCursorAction(session, path, available, editing, {
    id: "grove.markdown.codeBlock",
    title,
    outside,
    allowSelection: true,
    Dialog: CodeBlockDialog,
  });
}
function CodeBlockDialog({ editing, target, close }: CursorDialogProps) {
  const { model, version, selection } = target;
  const [source] = useState(() =>
    target.issue
      ? undefined
      : {
          text: model.getValue(),
          start: model.getOffsetAt(selection.getStartPosition()),
          end: model.getOffsetAt(selection.getEndPosition()),
        },
  );
  const [language, setLanguage] = useState("");
  const [reply, setReply] = useState<CodeBlockResult>();
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    if (!source) return;
    return previewMarkdownEdit<CodeBlockRequest, CodeBlockResult>(
      BlockWorker,
      { ...source, language },
      setReply,
      { kind: "limit" },
    );
  }, [source, language]);
  const plan = reply?.kind === "edit" ? reply : undefined;
  const message =
    target.issue ||
    error ||
    (reply?.kind === "outside"
      ? outside
      : reply?.kind === "language"
        ? tr(
            "先頭は半角英数字で、半角英数字と + _ . # - を64文字以内で入力してください。",
            "Start with a letter or digit. Use up to 64 ASCII letters, digits or + _ . # -.",
          )
        : reply?.kind === "limit"
          ? tr(
              "解析できません。原稿を短くして開き直してください。",
              "Could not parse the document. Shorten it and reopen the dialog.",
            )
          : "");
  function apply() {
    const pane = editing.current;
    if (
      !plan ||
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      model.getVersionId() !== version ||
      pane.inComposition ||
      pane.getDomNode()?.closest("[data-editor-composing]") ||
      pane.getOption(editor.EditorOption.readOnly) ||
      pane.getSelections()?.length !== 1 ||
      !pane.getSelection()?.equalsSelection(selection)
    ) {
      setError(
        tr(
          "原稿か選択範囲が変わりました。開き直してください。",
          "The document or selection changed. Reopen the dialog.",
        ),
      );
      return;
    }
    const { from, to, replacement, cursor } = plan;
    const start = model.getPositionAt(from);
    const end = model.getPositionAt(to);
    const row = start.lineNumber + 1;
    const prefix = cursor - from;
    const edits =
      selection.isEmpty() || from === to
        ? [{ range: Range.fromPositions(start, end), text: replacement }]
        : [
            {
              range: Range.fromPositions(start),
              text: replacement.slice(0, prefix),
              forceMoveMarkers: true,
            },
            {
              range: Range.fromPositions(end),
              text: replacement.slice(prefix + to - from),
            },
          ];
    if (
      !withLineWrapping(model, start.lineNumber, end.lineNumber, () =>
        applyEditorEdits(pane, model, "markdown-code-block", edits, [
          new Selection(row, 1, row, 1),
        ]),
      )
    ) {
      setError(
        tr(
          "コードブロックを作成できませんでした。",
          "Could not create the code block.",
        ),
      );
      return;
    }
    pane.revealLineInCenterIfOutsideViewport(row);
    close();
  }
  return (
    <Modal title={title} close={close}>
      <section className="dialog grid min-w-0 w-[min(560px,calc(100vw-1.5rem))]! gap-3 text-sm">
        <h3 className="m-0!">{title}</h3>
        {!target.issue && (
          <>
            <label className="flex flex-wrap items-center gap-2">
              {tr("言語（任意）", "Language (optional)")}
              <input
                className="w-36!"
                value={language}
                placeholder="ts, python, …"
                onChange={(e) => {
                  setReply(undefined);
                  setLanguage(e.target.value);
                }}
              />
            </label>
            <p className="m-0 text-xs">
              {selection.isEmpty()
                ? tr(
                    "空行を置き換え、本文にカーソルを置きます。",
                    "Replace the blank line and start typing inside the block.",
                  )
                : tr(
                    "選択範囲にかかる行全体を囲みます。",
                    "Wrap entire lines touched by the selection.",
                  )}
            </p>
          </>
        )}
        {message ? (
          <p role="alert">{message}</p>
        ) : plan ? (
          <pre className="m-0 min-w-0 max-h-[35vh] overflow-auto rounded bg-black/25 p-2 whitespace-pre">
            {plan.replacement}
          </pre>
        ) : (
          <output>{tr("原稿を確認中", "Checking document")}</output>
        )}
        <footer className="flex justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={!plan || !!message}
            onClick={apply}
          >
            {tr("作成", "Create")}
          </button>
        </footer>
      </section>
    </Modal>
  );
}
