import { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { attachTextMateHighlighting } from "./textMate/highlighting.ts";
import { reviewLanguage } from "./languages.ts";
import { diffStatus } from "./diffStatus.ts";
import { options } from "./monaco.ts";
import { checkpointTextFormat } from "./checkpointTextFormat.ts";

// Monaco の既定の計算上限5秒に、Worker の起動と応答のための同じ時間を加える。
const diffResponseTimeoutMs = 10_000;

const captionClass =
  "max-h-[3lh] min-w-0 overflow-auto wrap-anywhere focus-visible:outline focus-visible:outline-grove-green";

// Monaco 0.58 は横並びと行内の表示切り替えで左右の ariaLabel を空にする。
function keepPaneLabel(pane: editor.ICodeEditor, label: string) {
  pane.updateOptions({ ariaLabel: label });
  return pane.onDidChangeConfiguration((event) => {
    if (
      event.hasChanged(editor.EditorOption.ariaLabel) &&
      !pane.getRawOptions().ariaLabel
    )
      pane.updateOptions({ ariaLabel: label });
  });
}

export function ReadOnlyDiff({
  before,
  after,
  beforeHasBom = before.startsWith("\uFEFF"),
  afterHasBom = after.startsWith("\uFEFF"),
  language,
  originalLanguage = language,
  path,
  oldPath,
  originalLabel,
  modifiedLabel,
  onIncomplete,
}: {
  before: string;
  after: string;
  beforeHasBom?: boolean;
  afterHasBom?: boolean;
  language: string;
  originalLanguage?: string;
  path?: string;
  oldPath?: string;
  originalLabel: string;
  modifiedLabel: string;
  onIncomplete?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState(false);
  const originalFormat = useMemo(
    () => formatDescription(before, beforeHasBom),
    [before, beforeHasBom],
  );
  const modifiedFormat = useMemo(
    () => formatDescription(after, afterHasBom),
    [after, afterHasBom],
  );
  useLayoutEffect(() => {
    if (!host.current) return;
    const diff = editor.createDiffEditor(host.current, {
      ...options,
      readOnly: true,
      originalEditable: false,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: false,
      renderSideBySideInlineBreakpoint: 680,
    });
    const original = editor.createModel(
      modelText(before, beforeHasBom),
      reviewLanguage(originalLanguage),
    );
    const modified = editor.createModel(
      modelText(after, afterHasBom),
      reviewLanguage(language),
    );
    const comparison = diff.createViewModel({ original, modified });
    setPending(!!onIncomplete);
    const deadline =
      onIncomplete && setTimeout(onIncomplete, diffResponseTimeoutMs);
    const changes =
      onIncomplete &&
      diff.onDidUpdateDiff(() => {
        const status = diffStatus(diff);
        if (status === "pending") return;
        clearTimeout(deadline);
        if (status === "incomplete") onIncomplete();
        else setPending(false);
      });
    diff.setModel(comparison);
    const leftLabel = keepPaneLabel(diff.getOriginalEditor(), originalLabel);
    const rightLabel = keepPaneLabel(diff.getModifiedEditor(), modifiedLabel);
    const originalPath = oldPath ?? path;
    const originalHighlight =
      originalPath &&
      attachTextMateHighlighting(diff.getOriginalEditor(), originalPath);
    const modifiedHighlight =
      path && attachTextMateHighlighting(diff.getModifiedEditor(), path);
    return () => {
      clearTimeout(deadline);
      changes?.dispose();
      leftLabel.dispose();
      rightLabel.dispose();
      if (originalHighlight) originalHighlight();
      if (modifiedHighlight) modifiedHighlight();
      diff.setModel(null);
      comparison.dispose();
      diff.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [
    before,
    after,
    beforeHasBom,
    afterHasBom,
    language,
    originalLanguage,
    path,
    oldPath,
    originalLabel,
    modifiedLabel,
    onIncomplete,
  ]);
  return (
    <div className="@container flex min-h-0 flex-1 flex-col rounded border border-grove-line">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2 border-b border-grove-line px-2 py-1 text-xs text-grove-dim @min-[680px]:grid-cols-2">
        <span className={captionClass} title={originalLabel}>
          {originalLabel} · {originalFormat}
        </span>
        <span aria-hidden="true" className="@min-[680px]:hidden">
          →
        </span>
        <span className={captionClass} title={modifiedLabel}>
          {modifiedLabel} · {modifiedFormat}
        </span>
      </div>
      {pending && (
        <output className="px-2 text-grove-dim">
          {tr("差分を計算中…", "Computing diff…")}
        </output>
      )}
      <div ref={host} className="min-h-0 flex-1" />
    </div>
  );
}

function modelText(text: string, bom: boolean) {
  // Monaco は先頭の U+FEFF を取り除くため、本文の文字ならその前に BOM を補う。
  return !bom && text.startsWith("\uFEFF") ? "\uFEFF" + text : text;
}

function formatDescription(text: string, bom: boolean) {
  const { ending } = checkpointTextFormat(text);
  const lineEndings =
    ending === "mixed"
      ? tr("改行が混在", "mixed endings")
      : (ending ?? tr("改行なし", "no line endings"));
  return `${lineEndings} · ${bom ? tr("BOM あり", "BOM") : tr("BOM なし", "no BOM")}`;
}
