import {
  lazy,
  Suspense,
  useCallback,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { tr } from "../../shared/ja.ts";
import type { MarkdownBlock } from "../preview/MarkdownPreview.tsx";
import {
  MarkdownTextSizeSelect,
  useMarkdownTextSize,
} from "../preview/MarkdownTextSize.tsx";
import { synchronizeMarkdownScroll } from "./markdownScroll.ts";
import { editorAction } from "./editorStyles.ts";

const Markdown = lazy(async () => ({
  default: (await import("../preview/MarkdownPreview.tsx")).MarkdownPreview,
}));

// Dense tables spend more time in sanitization and layout than parsing.
// Limit both long lines and many short rows, and coalesce a burst of typing.
const maxLiveLength = 32768;
const maxLiveLines = 1024;
const typingPauseMs = 200;

export type OpenMarkdownLink = (
  path: string,
  findLine: ((content: string) => number | undefined) | undefined,
  signal: AbortSignal,
  report: (message: string) => void,
) => Promise<boolean>;

export function LiveMarkdown({
  session,
  path,
  openMarkdownLink,
  pane,
  model,
  sideBySide,
  canPlaceSideBySide,
  toggleLayout,
}: {
  path: string;
  session?: string;
  openMarkdownLink?: OpenMarkdownLink;
  pane: editor.IStandaloneCodeEditor;
  model: editor.ITextModel;
  sideBySide: boolean;
  canPlaceSideBySide: boolean;
  toggleLayout: () => void;
}) {
  const imageSource = useMemo(
    () => (session ? { session, path } : undefined),
    [session, path],
  );
  const [snapshot, setSnapshot] = useState(() => ({
    text: model.getValue(),
    version: model.getAlternativeVersionId(),
  }));
  // A model edit can arrive after refresh() queues a render but before React commits it.
  const requestedVersion = useRef(snapshot.version);
  const [sync, setSync] = useState(true);
  const widthHintId = useId();
  const [rendered, setRendered] = useState<{
    snapshot: typeof snapshot;
    blocks: MarkdownBlock[];
  }>();
  const onBlocks = useCallback(
    (blocks: MarkdownBlock[]) => setRendered({ snapshot, blocks }),
    [snapshot],
  );
  const [pending, setPending] = useState<"automatic" | "manual">();
  const panel = useRef<HTMLElement>(null);
  const [failure, setFailure] = useState<string>();
  const navigation = useRef<AbortController | undefined>(undefined);
  const opener = useRef(openMarkdownLink);
  useLayoutEffect(() => {
    opener.current = openMarkdownLink;
  }, [openMarkdownLink]);
  const cancelLink = useCallback(() => {
    navigation.current?.abort();
    navigation.current = undefined;
    setFailure(undefined);
  }, []);
  const canOpen = !!openMarkdownLink;
  const fileLinks = useMemo(
    () =>
      canOpen
        ? {
            path,
            cancel: cancelLink,
            open(
              target: string,
              findLine: ((content: string) => number | undefined) | undefined,
            ) {
              if (
                !opener.current ||
                model.isDisposed() ||
                pane.getModel() !== model ||
                model.getAlternativeVersionId() !== snapshot.version
              )
                return;
              const controller = new AbortController();
              navigation.current = controller;
              void opener.current(
                target,
                findLine,
                controller.signal,
                (message) => {
                  if (!controller.signal.aborted) setFailure(message);
                },
              );
            },
          }
        : undefined,
    [canOpen, path, cancelLink, model, pane, snapshot.version],
  );
  const [textSize, changeTextSize] = useMarkdownTextSize(panel);
  const scrollSync = useRef<ReturnType<typeof synchronizeMarkdownScroll>>(null);
  const refresh = useCallback(() => {
    if (model.isDisposed() || pane.getModel() !== model) return;
    requestedVersion.current = model.getAlternativeVersionId();
    setSnapshot({
      text: model.getValue(),
      version: requestedVersion.current,
    });
    setPending(undefined);
  }, [model, pane]);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let composing = false;
    let waitingForComposition = false;
    function schedule() {
      cancelLink();
      clearTimeout(timer);
      timer = undefined;
      waitingForComposition = composing;
      if (model.isDisposed() || pane.getModel() !== model) return;
      if (model.getAlternativeVersionId() === requestedVersion.current) {
        setPending(undefined);
        return;
      }
      const manual =
        model.getValueLength() > maxLiveLength ||
        model.getLineCount() > maxLiveLines;
      if (panel.current?.contains(document.activeElement))
        panel.current.focus({ preventScroll: true });
      setPending(manual ? "manual" : "automatic");
      if (!manual && !composing)
        timer = setTimeout(() => {
          timer = undefined;
          refresh();
        }, typingPauseMs);
    }
    function finishComposition() {
      composing = false;
      if (waitingForComposition) schedule();
    }
    const subscriptions = [
      model.onDidChangeContent(schedule),
      pane.onDidCompositionStart(() => {
        composing = true;
        if (timer !== undefined) schedule();
      }),
      pane.onDidCompositionEnd(finishComposition),
      pane.onDidBlurEditorText(finishComposition),
    ];
    return () => {
      clearTimeout(timer);
      navigation.current?.abort();
      subscriptions.forEach((subscription) => subscription.dispose());
    };
  }, [pane, model, refresh, cancelLink]);
  useLayoutEffect(() => {
    if (!sync || pending || !panel.current || rendered?.snapshot !== snapshot)
      return;
    const connection = synchronizeMarkdownScroll(
      pane,
      panel.current,
      rendered.blocks,
      () =>
        !model.isDisposed() &&
        pane.getModel() === model &&
        model.getAlternativeVersionId() === snapshot.version,
    );
    scrollSync.current = connection;
    return () => {
      scrollSync.current = null;
      connection.dispose();
    };
  }, [pane, model, pending, rendered, snapshot, sync]);
  useLayoutEffect(() => {
    scrollSync.current?.remeasureTextLayout();
  }, [textSize]);
  return (
    <div className="gc-live-markdown flex min-h-0 min-w-0 flex-col bg-[#141b18]">
      <div className="flex min-h-7 shrink-0 flex-wrap items-center gap-x-2 px-2 text-xs">
        <button
          className={`${editorAction} aria-disabled:opacity-55 aria-disabled:hover:bg-transparent aria-disabled:hover:text-[#c3d2cb]`}
          type="button"
          aria-disabled={!canPlaceSideBySide || undefined}
          aria-describedby={canPlaceSideBySide ? undefined : widthHintId}
          onClick={toggleLayout}
        >
          {sideBySide
            ? tr("上下に並べる", "Stack vertically")
            : tr("左右に並べる", "Side by side")}
        </button>
        <MarkdownTextSizeSelect size={textSize} changeSize={changeTextSize} />
        <label className="flex min-h-7 cursor-pointer items-center gap-1.5 text-[#c3d2cb]">
          <input
            className="accent-[#38a875]"
            type="checkbox"
            checked={sync}
            onChange={(event) => setSync(event.currentTarget.checked)}
          />
          {tr("スクロールを同期", "Sync scrolling")}
        </label>
        {!canPlaceSideBySide && (
          <span id={widthHintId} className="wrap-anywhere text-grove-dim">
            {tr("エディターを広げてください。", "Widen the editor.")}
          </span>
        )}
      </div>
      {failure && (
        <div
          role="alert"
          className="shrink-0 px-2 py-1 text-xs wrap-anywhere text-amber-200"
        >
          {failure}
        </div>
      )}
      <section
        ref={panel}
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Tab must reach the scroll region for PageDown even when it contains focusable controls.
        tabIndex={0}
        aria-label={tr("Markdown プレビュー", "Markdown preview")}
        className="document-preview focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#38a875] min-h-0 overflow-auto wrap-anywhere px-[14px] py-[9px] font-sans text-[14px] leading-[1.6] text-[#dbe4df]"
      >
        {pending && (
          <div className="sticky top-0 z-10 bg-[#141b18] text-xs text-[#bccdc4]">
            {pending === "manual" ? (
              <>
                {tr(
                  "文書が大きいため、編集前の内容を表示しています。",
                  "Large document. Showing the previous version.",
                )}{" "}
                <button
                  className={editorAction}
                  type="button"
                  onClick={() => {
                    panel.current?.focus({ preventScroll: true });
                    refresh();
                  }}
                >
                  {tr("表示を更新", "Refresh preview")}
                </button>
              </>
            ) : (
              tr("更新中…", "Updating…")
            )}
          </div>
        )}
        <div inert={!!pending} aria-busy={!!pending}>
          <Suspense>
            <Markdown
              key={snapshot.text}
              text={snapshot.text}
              textSize={textSize}
              onBlocks={onBlocks}
              fileLinks={fileLinks}
              imageSource={imageSource}
              stale={!!pending}
            />
          </Suspense>
        </div>
      </section>
    </div>
  );
}
