// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { synchronizeMarkdownScroll } from "./markdownScroll.ts";

function scrollbarFixture() {
  let nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const frame = ++nextFrame;
    frames.set(frame, callback);
    return frame;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: number) =>
    frames.delete(frame),
  );
  function nextPaint() {
    const callbacks = Array.from(frames.values());
    frames.clear();
    callbacks.forEach((callback) => callback(0));
  }

  const panel = document.createElement("section");
  document.body.append(panel);
  const content = panel.appendChild(document.createElement("div"));
  const previewPositions = [100, 300];
  const blockHeights = [30, 30];
  let previewViewport = 200;
  Object.defineProperties(panel, {
    clientHeight: { get: () => previewViewport },
    scrollHeight: { value: 800 },
  });
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 40, 400, 200),
  );
  const blocks = previewPositions.map((_position, index) => {
    const element = content.appendChild(document.createElement("p"));
    vi.spyOn(element, "getBoundingClientRect").mockImplementation(
      () =>
        new DOMRect(
          0,
          40 + previewPositions[index] - panel.scrollTop,
          400,
          blockHeights[index],
        ),
    );
    return { line: index + 2, element };
  });

  let editorTop = 300;
  let editorScrolled:
    | Parameters<editor.IStandaloneCodeEditor["onDidScrollChange"]>[0]
    | undefined;
  function scrollEditor(top: number) {
    const scrollTopChanged = editorTop !== top;
    editorTop = top;
    editorScrolled?.({
      scrollTop: top,
      scrollTopChanged,
      scrollHeight: 1000,
      scrollHeightChanged: false,
      scrollLeft: 0,
      scrollLeftChanged: false,
      scrollWidth: 400,
      scrollWidthChanged: false,
    });
  }
  function scrollPreview(top: number) {
    panel.scrollTop = top;
    panel.dispatchEvent(new Event("scroll"));
  }
  let resize: () => void;
  let layoutChanged: () => void;
  const editorPositions = [100, 500];
  const pane = {
    getScrollTop: () => editorTop,
    getScrollHeight: () => 1000,
    getLayoutInfo: () => ({ height: 200 }),
    getTopForLineNumber: (line: number) => editorPositions[line - 2],
    setScrollTop: vi.fn(scrollEditor),
    onDidScrollChange: (callback: typeof editorScrolled) => {
      editorScrolled = callback;
      return {
        dispose: () => {
          editorScrolled = undefined;
        },
      };
    },
    onDidLayoutChange: (callback: () => void) => {
      layoutChanged = callback;
      return { dispose() {} };
    },
    onDidContentSizeChange: () => ({ dispose() {} }),
  } satisfies Partial<Record<keyof editor.IStandaloneCodeEditor, unknown>>;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  return {
    blocks,
    blockHeights,
    editorPositions,
    nextPaint,
    previewPositions,
    resize: () => resize(),
    changeLayout: () => layoutChanged(),
    scrollEditor,
    scrollPreview,
    setPreviewViewport: (height: number) => {
      previewViewport = height;
    },
    pane: pane as unknown as editor.IStandaloneCodeEditor,
    panel,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

test("原稿を開いていた位置にプレビューを合わせる", () => {
  const { blocks, nextPaint, pane, panel, scrollPreview } = scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  scrollPreview(550);
  nextPaint();
  expect(panel.scrollTop).toBe(200);
  expect(pane.getScrollTop()).toBe(300);
  scroll.dispose();
});

test("どちらを操作しても対応する位置へ移り、反映されたスクロールは元へ返さない", () => {
  const { blocks, nextPaint, pane, panel, scrollEditor, scrollPreview } =
    scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  scrollPreview(200);
  nextPaint();
  expect(pane.setScrollTop).not.toHaveBeenCalled();

  scrollPreview(250);
  nextPaint();
  nextPaint();
  expect(pane.getScrollTop()).toBe(400);
  expect(pane.setScrollTop).toHaveBeenCalledTimes(1);

  scrollEditor(200);
  nextPaint();
  expect(panel.scrollTop).toBe(150);
  scrollPreview(150);
  nextPaint();
  expect(pane.setScrollTop).toHaveBeenCalledTimes(1);
  scroll.dispose();
});

test("原稿の表示範囲を超える見出しは原稿の末尾まで移動して表示する", () => {
  const { blocks, editorPositions, nextPaint, pane, panel, scrollPreview } =
    scrollbarFixture();
  editorPositions[1] = 970;
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  scrollPreview(300);
  nextPaint();
  expect(pane.getScrollTop()).toBe(800);
  nextPaint();
  expect(panel.scrollTop).toBe(300);
  scroll.dispose();
});

test("プレビューの描画が高くなったときは現在の原稿の位置から測り直す", () => {
  const { blocks, nextPaint, pane, panel, previewPositions, resize } =
    scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  previewPositions[1] = 500;
  resize();
  nextPaint();
  expect(panel.scrollTop).toBe(300);
  expect(pane.getScrollTop()).toBe(300);
  scroll.dispose();
});

test("実行を待つ間に別の版へ変わったときや同期を解除したときは移動しない", () => {
  const { blocks, nextPaint, pane, panel, scrollEditor, scrollPreview } =
    scrollbarFixture();
  let current = true;
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => current);
  nextPaint();
  scrollEditor(400);
  current = false;
  nextPaint();
  expect(panel.scrollTop).toBe(200);

  current = true;
  scrollPreview(300);
  scroll.dispose();
  nextPaint();
  expect(pane.getScrollTop()).toBe(400);
});

test("プレビューで移動できる範囲が短くても原稿を引き戻さない", () => {
  const {
    blocks,
    nextPaint,
    pane,
    panel,
    scrollEditor,
    scrollPreview,
    setPreviewViewport,
  } = scrollbarFixture();
  setPreviewViewport(700);
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  expect(panel.scrollTop).toBe(100);
  scrollPreview(100);
  nextPaint();
  expect(pane.getScrollTop()).toBe(300);
  expect(pane.setScrollTop).not.toHaveBeenCalled();

  scrollEditor(400);
  nextPaint();
  expect(panel.scrollTop).toBe(100);
  expect(pane.getScrollTop()).toBe(400);
  scroll.dispose();
});

test("サイズ変更によるプレビューの末尾への移動で原稿を引き戻さない", () => {
  const { blocks, nextPaint, pane, panel, scrollPreview, setPreviewViewport } =
    scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  scrollPreview(200);
  setPreviewViewport(700);
  scrollPreview(100);
  nextPaint();
  expect(panel.scrollTop).toBe(100);
  expect(pane.getScrollTop()).toBe(300);
  scroll.dispose();
});

test("先頭から続く一つのブロックでも内部の位置を両方向で合わせる", () => {
  const {
    blocks,
    blockHeights,
    editorPositions,
    nextPaint,
    pane,
    panel,
    previewPositions,
    scrollPreview,
  } = scrollbarFixture();
  blocks[1].element.remove();
  editorPositions[0] = 0;
  previewPositions[0] = 0;
  blockHeights[0] = 800;
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  expect(panel.scrollTop).toBe(240);
  scrollPreview(400);
  nextPaint();
  expect(pane.getScrollTop()).toBe(500);
  scroll.dispose();
});
test("HTML だけで対応点がない文書でも両ペインの移動範囲を合わせる", () => {
  const { pane, panel, nextPaint, scrollPreview } = scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, [], () => true);
  nextPaint();
  expect(panel.scrollTop).toBe(225);
  scrollPreview(600);
  nextPaint();
  expect(pane.getScrollTop()).toBe(800);
  scroll.dispose();
});

test("プレビューを読んでいる間に図の高さが変わっても原稿を動かさず、次の操作では新しい位置を使う", () => {
  const {
    blocks,
    pane,
    panel,
    nextPaint,
    scrollPreview,
    previewPositions,
    resize,
  } = scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  scrollPreview(250);
  nextPaint();
  expect(pane.getScrollTop()).toBe(400);
  previewPositions[1] = 500;
  resize();
  nextPaint();
  expect(pane.getScrollTop()).toBe(400);
  expect(panel.scrollTop).toBe(250);
  scrollPreview(500);
  nextPaint();
  expect(pane.getScrollTop()).toBe(500);
  scrollPreview(0);
  nextPaint();
  expect(pane.getScrollTop()).toBe(0);
  scroll.dispose();
});
test("文字サイズ変更のスクロール補正が通知されても原稿を基準に位置を合わせる", () => {
  const { blocks, nextPaint, pane, panel, previewPositions, scrollPreview } =
    scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();

  previewPositions[1] = 500;
  panel.scrollTop = 310;
  scroll.remeasureTextLayout();
  scrollPreview(310);
  nextPaint();
  expect(panel.scrollTop).toBe(300);
  expect(pane.getScrollTop()).toBe(300);
  expect(pane.setScrollTop).not.toHaveBeenCalled();
  scroll.dispose();
});

test("プレビューを読んでいるときは文字サイズを変えても両側の位置を保ち、次の操作で新しい位置を使う", () => {
  const { blocks, pane, panel, nextPaint, scrollPreview, previewPositions } =
    scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, blocks, () => true);
  nextPaint();
  scrollPreview(250);
  nextPaint();
  expect(pane.getScrollTop()).toBe(400);

  // Chromium のスクロール補正が非同期に届く前に新しい寸法を知らせる。
  previewPositions[1] = 500;
  panel.scrollTop = 300;
  scroll.remeasureTextLayout();
  nextPaint();
  expect(panel.scrollTop).toBe(300);
  expect(pane.getScrollTop()).toBe(400);
  scrollPreview(350);
  nextPaint();
  expect(pane.getScrollTop()).toBe(350);
  scroll.dispose();
});

test("スクロール不要のプレビューが原稿の先頭へ引き戻すことはない", () => {
  const { pane, panel, nextPaint, scrollPreview, setPreviewViewport } =
    scrollbarFixture();
  setPreviewViewport(800);
  const scroll = synchronizeMarkdownScroll(pane, panel, [], () => true);
  nextPaint();
  scrollPreview(0);
  nextPaint();
  expect(pane.getScrollTop()).toBe(300);
  scroll.dispose();
});

test("配置を変えたときは読んでいるプレビューの位置から原稿を合わせる", () => {
  const {
    pane,
    panel,
    scrollPreview,
    setPreviewViewport,
    changeLayout,
    nextPaint,
  } = scrollbarFixture();
  const scroll = synchronizeMarkdownScroll(pane, panel, [], () => true);
  nextPaint();
  scrollPreview(300);
  nextPaint();
  expect(pane.getScrollTop()).toBe(400);
  setPreviewViewport(400);
  changeLayout();
  nextPaint();
  expect(panel.scrollTop).toBe(300);
  expect(pane.getScrollTop()).toBe(600);
  scroll.dispose();
});
