import { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { options } from "./monaco.ts";
import { formattingEdits } from "./formattingEdits.ts";

type DiffStatus = "pending" | "ready" | "incomplete";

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

export function PrettierPreview({
  path,
  language,
  source,
  formatted,
  config,
  close,
  apply,
}: {
  path: string;
  language: string;
  source: string;
  formatted: string;
  config?: string;
  close: () => void;
  apply: (edits: editor.IIdentifiedSingleEditOperation[]) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const comparison = useRef<editor.IStandaloneDiffEditor | null>(null);
  const [status, setStatus] = useState<DiffStatus>("pending");
  const beforeLabel = tr("整形前", "Before formatting");
  const afterLabel = tr("整形後", "After formatting");
  useLayoutEffect(() => {
    if (!host.current) return;
    const original = editor.createModel(source, language);
    const modified = editor.createModel(formatted, language);
    const diff = editor.createDiffEditor(host.current, {
      ...options,
      readOnly: true,
      originalEditable: false,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: false,
      originalAriaLabel: beforeLabel,
      modifiedAriaLabel: afterLabel,
      renderValidationDecorations: "off",
      scrollBeyondLastLine: false,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
      diffWordWrap: "on",
    });
    comparison.current = diff;
    const changes = diff.onDidUpdateDiff(() => setStatus(diffStatus(diff)));
    diff.setModel({ original, modified });
    return () => {
      comparison.current = null;
      changes.dispose();
      diff.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [afterLabel, beforeLabel, formatted, language, source]);
  const title = tr("整形の差分", "Formatting preview");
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
          aria-busy={status === "pending"}
          className="h-[min(45vh,380px)] min-w-0 border border-grove-line"
        />
        <div className="bar mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          {status === "pending" && (
            <output>{tr("差分を計算中…", "Calculating differences…")}</output>
          )}
          {status === "incomplete" && (
            <output>
              {tr(
                "差分全体を表示できませんでした。",
                "Could not show the full difference.",
              )}
            </output>
          )}
          <button
            type="button"
            className="primary"
            disabled={status !== "ready"}
            onClick={() => {
              const diff = comparison.current;
              const models = diff?.getModel();
              const changes = diff?.getLineChanges();
              if (!diff || !models || !changes || diffStatus(diff) !== "ready")
                return;
              const edits = formattingEdits(
                models.original,
                models.modified,
                changes,
              );
              if (edits) apply(edits);
              else setStatus("incomplete");
            }}
          >
            {tr("適用", "Apply")}
          </button>
        </div>
      </section>
    </Modal>
  );
}
