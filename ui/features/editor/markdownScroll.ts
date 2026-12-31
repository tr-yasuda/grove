import type { editor } from "monaco-editor/editor/editor.api.js";
import type { MarkdownBlock } from "../preview/MarkdownPreview.tsx";

type ScrollPosition = { editor: number; preview: number };
type ScrollSide = keyof ScrollPosition;

function measureScrollGeometry(
  pane: editor.IStandaloneCodeEditor,
  panel: HTMLElement,
  blocks: readonly MarkdownBlock[],
) {
  const editorHeight = pane.getScrollHeight();
  const previewHeight = panel.scrollHeight;
  const offset =
    panel.scrollTop - panel.getBoundingClientRect().top - panel.clientTop;
  const anchors: ScrollPosition[] = [{ editor: 0, preview: 0 }];
  let hasRenderedContent = false;
  for (const { line, element } of blocks) {
    if (!panel.contains(element)) continue;
    const bounds = element.getBoundingClientRect();
    if (bounds.height <= 0) continue;
    const editorTop = pane.getTopForLineNumber(line);
    const previewTop = bounds.top + offset;
    if (editorTop < 0 || previewTop < 0) continue;
    hasRenderedContent = true;
    const previous = anchors[anchors.length - 1];
    if (editorTop > previous.editor && previewTop > previous.preview) {
      anchors.push({ editor: editorTop, preview: previewTop });
    }
  }
  if (!hasRenderedContent) {
    // Raw HTML can fill the preview without any Markdown block markers.
    const editor = editorHeight - pane.getLayoutInfo().height;
    const preview = previewHeight - panel.clientHeight;
    if (editor > 0 && preview > 0) anchors.push({ editor, preview });
    return { anchors, editorHeight, previewHeight };
  }
  const last = anchors[anchors.length - 1];
  if (editorHeight > last.editor && previewHeight > last.preview) {
    anchors.push({ editor: editorHeight, preview: previewHeight });
  }
  return { anchors, editorHeight, previewHeight };
}

function correspondingPosition(
  anchors: readonly ScrollPosition[],
  source: ScrollSide,
  target: ScrollSide,
  top: number,
): number {
  const nextIndex = anchors.findIndex((anchor) => anchor[source] >= top);
  if (nextIndex === -1) return anchors[anchors.length - 1][target];
  if (nextIndex === 0) return anchors[0][target];
  const previous = anchors[nextIndex - 1];
  const next = anchors[nextIndex];
  const progress = (top - previous[source]) / (next[source] - previous[source]);
  return previous[target] + (next[target] - previous[target]) * progress;
}

export function synchronizeMarkdownScroll(
  pane: editor.IStandaloneCodeEditor,
  panel: HTMLElement,
  blocks: readonly MarkdownBlock[],
  current: () => boolean,
) {
  let frame: number | undefined;
  let source: ScrollSide | undefined;
  let geometry: ReturnType<typeof measureScrollGeometry> | undefined;
  let expectedPreviewTop: number | undefined;
  let expectedEditorTop: number | undefined;
  let lastPreviewTop = panel.scrollTop;

  function schedule() {
    if (!current() || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!current()) return;
      source ??= "editor";
      geometry ??= measureScrollGeometry(pane, panel, blocks);
      const { anchors, editorHeight, previewHeight } = geometry;
      if (anchors.length < 2) return;
      if (source === "editor") {
        const top = correspondingPosition(
          anchors,
          "editor",
          "preview",
          pane.getScrollTop(),
        );
        const limit = Math.max(0, previewHeight - panel.clientHeight);
        const target = Math.min(top, limit);
        const previous = panel.scrollTop;
        if (previous !== target) {
          panel.scrollTop = target;
          lastPreviewTop = panel.scrollTop;
          if (lastPreviewTop !== previous) expectedPreviewTop = lastPreviewTop;
        }
      } else {
        const top = correspondingPosition(
          anchors,
          "preview",
          "editor",
          panel.scrollTop,
        );
        const limit = Math.max(0, editorHeight - pane.getLayoutInfo().height);
        const target = Math.round(Math.min(top, limit));
        if (target !== pane.getScrollTop()) {
          expectedEditorTop = target;
          pane.setScrollTop(target);
        }
      }
    });
  }

  function resize() {
    geometry = undefined;
    if (source !== "preview") schedule();
  }

  function previewScrolled() {
    const top = panel.scrollTop;
    const previous = lastPreviewTop;
    lastPreviewTop = top;
    const reflected = top === expectedPreviewTop;
    expectedPreviewTop = undefined;
    if (reflected || source === undefined) return;
    const limit = Math.max(0, panel.scrollHeight - panel.clientHeight);
    // A smaller scroll range can make the browser emit scroll without user input.
    if (top === limit && previous > limit) {
      resize();
      return;
    }
    source = "preview";
    schedule();
  }

  const subscriptions = [
    pane.onDidScrollChange(
      ({ scrollTop, scrollTopChanged, scrollHeightChanged }) => {
        if (scrollHeightChanged) resize();
        if (!scrollTopChanged) return;
        const reflected = scrollTop === expectedEditorTop;
        expectedEditorTop = undefined;
        if (reflected || source === undefined || scrollHeightChanged) return;
        source = "editor";
        schedule();
      },
    ),
    pane.onDidLayoutChange(() => {
      geometry = undefined;
      schedule();
    }),
    pane.onDidContentSizeChange(resize),
  ];
  panel.addEventListener("scroll", previewScrolled, { passive: true });
  const observer = new ResizeObserver(resize);
  observer.observe(panel);
  if (panel.firstElementChild) observer.observe(panel.firstElementChild);
  schedule();
  return {
    remeasureTextLayout() {
      const top = panel.scrollTop;
      if (top !== lastPreviewTop) {
        // Reading scrollTop applies Chromium's layout adjustment before its scroll event.
        lastPreviewTop = top;
        expectedPreviewTop = top;
      }
      resize();
    },
    dispose() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer.disconnect();
      panel.removeEventListener("scroll", previewScrolled);
      subscriptions.forEach((subscription) => subscription.dispose());
    },
  };
}
