import { editor, type IRange } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef } from "react";
import { tr } from "../../shared/ja.ts";
import { language, options } from "../editor/monaco.ts";
import { reviewLanguage } from "../editor/languages.ts";

export function SarifSourceEditor({
  path,
  text,
  range,
}: {
  path: string;
  text: string;
  range: IRange;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!host.current) return;
    const view = editor.create(host.current, {
      ...options,
      value: text,
      language: reviewLanguage(language(path)),
      readOnly: true,
      domReadOnly: true,
      wordWrap: "on",
      ariaLabel: tr(
        "解析時のソース（読み取り専用）",
        "Analysis source (read-only)",
      ),
    });
    view.setSelection(range);
    view.revealRangeInCenter(range);
    return () => view.dispose();
  }, [path, text, range]);
  return (
    <div
      ref={host}
      className="h-[min(16rem,32vh)] min-w-0 overflow-hidden rounded border border-grove-line"
    />
  );
}
