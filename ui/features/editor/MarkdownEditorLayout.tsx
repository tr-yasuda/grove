import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  readPreference,
  writePreference,
} from "../../shared/preferenceStorage.ts";
import { LiveMarkdown, type OpenMarkdownLink } from "./LiveMarkdown.tsx";

const MIN_SIDE_BY_SIDE_WIDTH_PX = 640;
const PREFERENCE_KEY = "grove.editor.markdownLayout";

export function MarkdownEditorLayout({
  children,
  preview,
}: {
  children: ReactNode;
  preview?: {
    pane: editor.IStandaloneCodeEditor;
    model: editor.ITextModel;
    path: string;
    session?: string;
    openMarkdownLink?: OpenMarkdownLink;
  };
}) {
  const container = useRef<HTMLDivElement>(null);
  const [preferredDirection, setPreferredDirection] = useState(() =>
    readPreference(PREFERENCE_KEY) === "side-by-side"
      ? "side-by-side"
      : "stacked",
  );
  const [canPlaceSideBySide, setCanPlaceSideBySide] = useState(false);
  const direction = canPlaceSideBySide ? preferredDirection : "stacked";
  const previewOpen = preview !== undefined;
  useLayoutEffect(() => {
    const element = container.current;
    if (!previewOpen || !element) return;
    const measure = () => {
      setCanPlaceSideBySide(element.clientWidth >= MIN_SIDE_BY_SIDE_WIDTH_PX);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [previewOpen]);

  function toggleLayout() {
    if (!canPlaceSideBySide) return;
    const next = preferredDirection === "stacked" ? "side-by-side" : "stacked";
    setPreferredDirection(next);
    writePreference(PREFERENCE_KEY, next);
  }

  return (
    <div
      ref={container}
      className="gc-markdown-editor-layout flex min-h-0 min-w-0 flex-1 flex-col"
      data-markdown-layout={preview ? direction : undefined}
    >
      {children}
      {preview && (
        <LiveMarkdown
          {...preview}
          sideBySide={direction === "side-by-side"}
          canPlaceSideBySide={canPlaceSideBySide}
          toggleLayout={toggleLayout}
        />
      )}
    </div>
  );
}
