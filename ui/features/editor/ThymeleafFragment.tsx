import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor, IPosition } from "monaco-editor/editor/editor.api.js";
import type { ThymeleafFragmentResult } from "../../../src/modules/thymeleaf/fragmentNavigation.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronRight, Code } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { textVersion } from "./textVersion.ts";

type Result = ThymeleafFragmentResult | { kind: "loading" };
const panelAction = `${editorAction} focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-grove-green`;

export function useThymeleafFragment(
  session: string,
  path: string,
  source: string,
  enabled: boolean,
  dirty: boolean,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const context = useMemo(
    () => ({ session, path, source, enabled, dirty }),
    [session, path, source, enabled, dirty],
  );
  const pending = useRef<AbortController | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const primaryAction = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<{
    context: typeof context;
    view: Result;
    position: IPosition;
    error?: string;
  }>();
  const shown = result?.context === context ? result : undefined;
  const view = shown?.view;
  const title = tr("Thymeleaf フラグメントを探す", "Find Thymeleaf fragment");
  const close = useCallback(() => {
    pending.current?.abort();
    setResult(undefined);
    pane.current?.focus();
  }, [pane]);
  useLayoutEffect(() => () => pending.current?.abort(), [context]);
  useLayoutEffect(() => {
    const region = panel.current;
    if (!region) return;
    if (view?.kind === "loading") region.focus();
    if (
      (view?.kind === "found" || view?.kind === "timeout") &&
      region === document.activeElement
    )
      primaryAction.current?.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close();
    }
    region.addEventListener("keydown", escape);
    return () => region.removeEventListener("keydown", escape);
  }, [view?.kind, close]);

  async function search(position: IPosition | null | undefined) {
    if (!position) return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const origin = { context, position };
    setResult({ ...origin, view: { kind: "loading" } });
    const show = (view: Result) => {
      if (!request.signal.aborted) setResult({ ...origin, view });
    };
    try {
      const version = await textVersion(source);
      if (request.signal.aborted) return;
      const requestId = crypto.randomUUID();
      const cancel = () => {
        void call("cancelThymeleafFragment", session, requestId).catch(
          () => {},
        );
      };
      request.signal.addEventListener("abort", cancel, { once: true });
      try {
        show(
          await call(
            "thymeleafFragment",
            session,
            path,
            version,
            position.lineNumber,
            position.column,
            requestId,
          ),
        );
      } finally {
        request.signal.removeEventListener("abort", cancel);
      }
    } catch {
      show({ kind: "unreadable" });
    }
  }

  async function open(
    found: Extract<ThymeleafFragmentResult, { kind: "found" }>,
  ) {
    const request = pending.current;
    if (!request || request.signal.aborted) return;
    const report = (error: string) => {
      if (!request.signal.aborted)
        setResult((current) =>
          current?.context === context ? { ...current, error } : current,
        );
    };
    try {
      const opened = await openLocation(
        found.location,
        undefined,
        request.signal,
        report,
      );
      if (opened && !request.signal.aborted) close();
    } catch {
      report(
        tr(
          "移動先を確認できませんでした。",
          "Could not verify the destination.",
        ),
      );
    }
  }

  if (
    !enabled ||
    !/(^|\/)src\/main\/resources\/templates\/.+\.html$/.test(path)
  )
    return {};
  const status = {
    noReference: tr(
      "th:replace または th:insert の ~{パス :: 名前} にカーソルを置いてください。",
      "Place the cursor in a ~{path :: name} expression in th:replace or th:insert.",
    ),
    missing: tr(
      "対象のテンプレートにフラグメント宣言が見つかりませんでした。",
      "No fragment declaration was found in the target template.",
    ),
    unsupportedMarkup: tr(
      "このテンプレートでは参照や宣言の位置を確認できませんでした。",
      "Could not verify the reference or declaration in this template.",
    ),
    ambiguous: tr(
      "同じ名前に一致する要素が複数あります。",
      "Multiple elements match this name.",
    ),
    stale: tr(
      "参照元が変わりました。変更を再読み込みしてから探し直してください。",
      "The source changed. Refresh changes and search again.",
    ),
    unreadable: tr(
      "テンプレートを読み込めませんでした。",
      "Could not read the template.",
    ),
  };
  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        aria-label={title}
        aria-expanded={!!view}
        title={
          dirty
            ? tr(
                "フラグメントを探すにはファイルを保存してください。",
                "Save the file before finding its fragment.",
              )
            : title
        }
        disabled={dirty}
        onClick={() =>
          view ? close() : void search(pane.current?.getPosition())
        }
      >
        <Code size={14} aria-hidden="true" />
        <span data-file-action-label className="@max-[640px]:sr-only">
          {title}
        </span>
      </button>
    ),
    panel: view && (
      <section
        ref={panel}
        aria-label={title}
        aria-busy={view.kind === "loading"}
        className={editorPanel}
        tabIndex={-1}
      >
        <div aria-live="polite">
          {view.kind === "loading" ? (
            <output>
              {tr("フラグメントを探しています…", "Finding the fragment…")}
            </output>
          ) : view.kind === "found" ? (
            <button
              ref={primaryAction}
              type="button"
              className={`${panelAction} !block max-w-full !h-auto min-h-[25px] text-left wrap-anywhere whitespace-normal`}
              onClick={() => void open(view)}
            >
              <span className="flex flex-wrap items-center gap-[6px]">
                <ChevronRight size={14} aria-hidden="true" />
                {tr("宣言を開く", "Open declaration")} <code>{view.name}</code>
              </span>{" "}
              <span className="block text-grove-dim">
                {view.location.path}:{view.location.line}:{view.location.column}
              </span>
            </button>
          ) : view.kind === "timeout" ? (
            <>
              <p role="alert" className={editorError}>
                {tr(
                  "フラグメントの検索が制限時間を超えました。",
                  "The fragment search timed out.",
                )}
              </p>
              <button
                ref={primaryAction}
                type="button"
                className={panelAction}
                onClick={() => void search(shown?.position)}
              >
                {tr("再試行", "Retry")}
              </button>
            </>
          ) : (
            <p>{status[view.kind]}</p>
          )}
          {shown?.error && (
            <p role="alert" className={editorError}>
              {shown.error}
            </p>
          )}
        </div>
        <div className="bar justify-end">
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </section>
    ),
  };
}
