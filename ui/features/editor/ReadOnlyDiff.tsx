import { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useMemo, useRef } from "react";
import { tr } from "../../shared/ja.ts";
import { attachTextMateHighlighting } from "./textMate/highlighting.ts";
import { reviewLanguage } from "./languages.ts";
import { options } from "./monaco.ts";
import { checkpointTextFormat } from "./checkpointTextFormat.ts";

const captionClass =
  "max-h-[3lh] min-w-0 overflow-auto wrap-anywhere focus-visible:outline focus-visible:outline-grove-green";

export function ReadOnlyDiff({
  before,
  after,
  language,
  originalLanguage = language,
  path,
  oldPath,
  originalLabel,
  modifiedLabel,
}: {
  before: string;
  after: string;
  language: string;
  originalLanguage?: string;
  path?: string;
  oldPath?: string;
  originalLabel: string;
  modifiedLabel: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const originalFormat = useMemo(() => formatDescription(before), [before]);
  const modifiedFormat = useMemo(() => formatDescription(after), [after]);
  useLayoutEffect(() => {
    if (!host.current) return;
    const diff = editor.createDiffEditor(host.current, {
      ...options,
      readOnly: true,
      originalEditable: false,
      originalAriaLabel: originalLabel,
      modifiedAriaLabel: modifiedLabel,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: false,
      renderSideBySideInlineBreakpoint: 680,
    });
    const original = editor.createModel(
      before,
      reviewLanguage(originalLanguage),
    );
    const modified = editor.createModel(after, reviewLanguage(language));
    const comparison = diff.createViewModel({ original, modified });
    diff.setModel(comparison);
    const originalPath = oldPath ?? path;
    const originalHighlight =
      originalPath &&
      attachTextMateHighlighting(diff.getOriginalEditor(), originalPath);
    const modifiedHighlight =
      path && attachTextMateHighlighting(diff.getModifiedEditor(), path);
    return () => {
      if (originalHighlight) originalHighlight();
      if (modifiedHighlight) modifiedHighlight();
      diff.setModel(null);
      // Cancel pending worker requests before releasing their text models.
      comparison.dispose();
      diff.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [
    before,
    after,
    language,
    originalLanguage,
    path,
    oldPath,
    originalLabel,
    modifiedLabel,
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
      <div ref={host} className="min-h-0 flex-1" />
    </div>
  );
}

function formatDescription(text: string) {
  const { bom, ending } = checkpointTextFormat(text);
  const lineEndings =
    ending === "mixed"
      ? tr("改行が混在", "mixed endings")
      : (ending ?? tr("改行なし", "no line endings"));
  return `${lineEndings} · ${bom ? tr("BOM あり", "BOM") : tr("BOM なし", "no BOM")}`;
}
