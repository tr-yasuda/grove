import { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { attachTextMateHighlighting } from "./textMate/highlighting.ts";
import { options } from "./monaco.ts";
import { formattingEdits } from "./formattingEdits.ts";

import { editsProduceText, MAX_TRACKED_EDITS } from "./applyEditorEdits.ts";

type DiffStatus = "pending" | "ready" | "incomplete";
type DiffState =
  | { status: "pending" | "incomplete" | "tooManyEdits" }
  | { status: "ready"; edits: editor.IIdentifiedSingleEditOperation[] };

function diffStatus(diff: editor.IStandaloneDiffEditor): DiffStatus {
  if (diff.getLineChanges() === null) return "pending";
  // Monaco 0.58 exposes partial mappings through getLineChanges even after a timeout.
  if (
    !("getDiffComputationResult" in diff) ||
    typeof diff.getDiffComputationResult !== "function"
  )
    return "incomplete";
  const result: unknown = diff.getDiffComputationResult();
  return result &&
    typeof result === "object" &&
    "quitEarly" in result &&
    result.quitEarly === false
    ? "ready"
    : "incomplete";
}

export function EditPreview({
  title,
  beforeLabel,
  afterLabel,
  path,
  language,
  editableSource,
  editableReplacement,
  plannedEdits,
  revealFirstChange = false,
  config,
  children,
  close,
  apply,
}: {
  title: string;
  beforeLabel: string;
  afterLabel: string;
  path: string;
  language: string;
  editableSource: string;
  editableReplacement: string;
  plannedEdits?: editor.IIdentifiedSingleEditOperation[];
  revealFirstChange?: boolean;
  config?: string;
  children?: ReactNode;
  close: () => void;
  apply: (edits: editor.IIdentifiedSingleEditOperation[]) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<DiffState>({ status: "pending" });
  useLayoutEffect(() => {
    if (!host.current) return;
    // Monaco strips the first BOM when creating a model. Keep any editable
    // U+FEFF pasted at column 1 in the coordinate space of the preview.
    const original = editor.createModel(`\uFEFF${editableSource}`, language);
    const modified = editor.createModel(
      `\uFEFF${editableReplacement}`,
      language,
    );
    // Monaco detects indentation for each model. Use a shared tab width so
    // unchanged tab-indented text stays in the same column on both sides.
    modified.updateOptions({ tabSize: original.getOptions().tabSize });
    const diff = editor.createDiffEditor(host.current, {
      ...options,
      readOnly: true,
      originalEditable: false,
      ignoreTrimWhitespace: false,
      // Monaco's advanced diff can include short unchanged lines inside a
      // replacement, making the line bookmark tracker treat them as deleted.
      diffAlgorithm: "legacy",
      renderOverviewRuler: false,
      originalAriaLabel: beforeLabel,
      modifiedAriaLabel: afterLabel,
      renderValidationDecorations: "off",
      scrollBeyondLastLine: false,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
      diffWordWrap: "on",
    });
    let revealed = false;
    const changes = diff.onDidUpdateDiff(() => {
      const status = diffStatus(diff);
      if (status !== "ready") {
        setState({ status });
        return;
      }
      const mappings = diff.getLineChanges();
      // 表示用の差分は1つの名前を複数の変更に分割することがある。
      // 件数制限は適用する編集に対して判定し、差分と同じ本文になることも確認する。
      const edits = plannedEdits
        ? editsProduceText(original, plannedEdits, editableReplacement)
          ? plannedEdits
          : undefined
        : mappings && formattingEdits(original, modified, mappings);
      if (!edits) setState({ status: "incomplete" });
      else if (edits.length > MAX_TRACKED_EDITS)
        setState({ status: "tooManyEdits" });
      else {
        const firstChange = mappings?.[0];
        if (revealFirstChange && !revealed && firstChange) {
          revealed = true;
          diff
            .getModifiedEditor()
            .revealLineInCenter(
              Math.max(1, firstChange.modifiedStartLineNumber),
              editor.ScrollType.Immediate,
            );
        }
        setState({ status, edits });
      }
    });
    const comparison = diff.createViewModel({ original, modified });
    diff.setModel(comparison);
    const originalHighlight = attachTextMateHighlighting(
      diff.getOriginalEditor(),
      path,
    );
    const modifiedHighlight = attachTextMateHighlighting(
      diff.getModifiedEditor(),
      path,
    );
    return () => {
      originalHighlight?.();
      modifiedHighlight?.();
      changes.dispose();
      diff.setModel(null);
      // The worker can reply after the text models are gone. Disposing the
      // comparison first makes Monaco ignore that reply.
      comparison.dispose();
      diff.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [
    afterLabel,
    beforeLabel,
    editableReplacement,
    editableSource,
    language,
    path,
    plannedEdits,
    revealFirstChange,
  ]);
  return (
    <Modal title={title} close={close}>
      <section className="dialog relative w-[min(920px,calc(100vw-1.5rem))]! p-4!">
        <h3>{title}</h3>
        <p className="my-2 wrap-anywhere">
          <code>{path}</code>
        </p>
        {config && (
          <p className="my-2 wrap-anywhere">
            {tr("使用した設定", "Configuration used")} <code>{config}</code>
          </p>
        )}
        <div className="mb-2 grid grid-cols-2 gap-x-3 text-xs">
          <span className="text-[#efb3b5]">− {beforeLabel}</span>
          <span className="text-[#a9d6b9]">+ {afterLabel}</span>
        </div>
        <div
          ref={host}
          aria-busy={state.status === "pending"}
          className="h-[min(45vh,380px)] min-w-0 border border-grove-line"
        />
        {children}
        <div className="bar mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          {state.status === "pending" && (
            <output>{tr("差分を計算中…", "Calculating differences…")}</output>
          )}
          {state.status === "incomplete" && (
            <output>
              {tr(
                "差分全体を表示できませんでした。",
                "Could not show the full difference.",
              )}
            </output>
          )}
          {state.status === "tooManyEdits" && (
            <output>
              {tr(
                "変更箇所が多く、行ブックマークを保ったまま適用できません。",
                "There are too many edits to apply while preserving line bookmarks.",
              )}
            </output>
          )}
          <button
            type="button"
            className="primary"
            disabled={state.status !== "ready"}
            onClick={() => {
              if (state.status === "ready") apply(state.edits);
            }}
          >
            {tr("適用", "Apply")}
          </button>
        </div>
      </section>
    </Modal>
  );
}
