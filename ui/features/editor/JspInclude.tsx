import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type { JspIncludeResult } from "../../../src/modules/jsp/includeNavigation.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronRight, Code } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { textVersion } from "./textVersion.ts";

type FoundInclude = Extract<JspIncludeResult, { kind: "found" }> & {
  sourceVersion: string;
  error?: string;
};
type IncludeView =
  | { kind: "loading" }
  | Exclude<JspIncludeResult, { kind: "found" }>
  | FoundInclude;

export function useJspInclude(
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
  const active = useRef<AbortController | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const targetButton = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<{
    context: typeof context;
    view: IncludeView;
  }>();
  const view = result?.context === context ? result.view : undefined;
  const close = useCallback(() => {
    active.current?.abort();
    setResult(undefined);
    pane.current?.focus();
  }, [pane]);

  useLayoutEffect(() => () => active.current?.abort(), [context]);
  useLayoutEffect(() => {
    const region = panel.current;
    if (!region) return;
    if (view?.kind === "loading") region.focus();
    if (view?.kind === "found" && region === document.activeElement)
      targetButton.current?.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close();
    }
    region.addEventListener("keydown", escape);
    return () => region.removeEventListener("keydown", escape);
  }, [view?.kind, close]);

  async function search() {
    const position = pane.current?.getPosition();
    if (!position) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    const { signal } = request;
    const show = (view: IncludeView) => {
      if (!signal.aborted) setResult({ context, view });
    };
    show({ kind: "loading" });
    try {
      const sourceVersion = await textVersion(source);
      if (signal.aborted) return;
      const requestId = crypto.randomUUID();
      const cancel = () => {
        void call("cancelJspInclude", session, requestId).catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const reply = await call(
          "jspInclude",
          session,
          path,
          sourceVersion,
          position.lineNumber,
          position.column,
          requestId,
        );
        show(reply.kind === "found" ? { ...reply, sourceVersion } : reply);
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    } catch {
      show({ kind: "unreadable" });
    }
  }

  async function open(found: FoundInclude) {
    const signal = active.current?.signal;
    if (!signal || signal.aborted) return;
    const report = (error: string) => {
      if (!signal.aborted) setResult({ context, view: { ...found, error } });
    };
    try {
      const opened = await openLocation(
        {
          session,
          path: found.path,
          line: 1,
          column: 1,
          version: found.version,
          sourceFile: { path, version: found.sourceVersion },
          jspConfigVersion: found.configVersion,
        },
        undefined,
        signal,
        report,
      );
      if (opened && !signal.aborted) close();
    } catch {
      report(
        tr(
          "移動先を確認できませんでした。",
          "Could not verify the destination.",
        ),
      );
    }
  }

  if (!enabled || !/(^|\/)src\/main\/webapp\/.+\.jspx?$/.test(path)) return {};
  const title = tr("JSP のインクルード先を探す", "Find JSP include");
  const messages = {
    noReference: tr(
      "静的 include の file 属性の値にカーソルを置いてください。",
      "Place the cursor in the file value of a static include.",
    ),
    unsupportedEncoding: tr(
      "参照元の文字エンコーディングを UTF-8 として確認できませんでした。",
      "Could not verify that the source encoding is UTF-8.",
    ),
    unsupportedConfiguration: tr(
      "web.xml から JSP の設定を確定できませんでした。対象の設定を確認してください。",
      "Could not determine the JSP settings. Check the relevant rules in web.xml.",
    ),
    unsupportedTagBody: tr(
      "カスタムタグの本文では静的 include として処理されるか確認できません。",
      "Could not verify that this is a static include inside the custom tag body.",
    ),
    unsupportedMarkup: tr(
      "JSPX のマークアップを確認できませんでした。",
      "Could not verify the JSPX markup.",
    ),
    unsupportedPath: tr(
      "同じ webapp 内のテキストファイルのパスを指定してください。",
      "Use a text file path within the same webapp.",
    ),
    stale: tr(
      "参照元が変わりました。変更を再読み込みしてから探し直してください。",
      "The source changed. Refresh changes and search again.",
    ),
    unreadable: tr(
      "JSP または移動先を読み込めませんでした。",
      "Could not read the JSP source or destination.",
    ),
    timeout: tr(
      "JSP の解析が制限時間を超えました。閉じてから探し直してください。",
      "JSP parsing timed out. Close this panel and search again.",
    ),
    missing: tr(
      "インクルード先が見つかりません。",
      "The included file was not found.",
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
                "インクルード先を探すにはファイルを保存してください。",
                "Save the file before finding its include.",
              )
            : title
        }
        disabled={dirty}
        onClick={() => (view ? close() : void search())}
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
              {tr(
                "インクルード先を探しています…",
                "Finding the included file…",
              )}
            </output>
          ) : view.kind === "found" ? (
            <button
              ref={targetButton}
              type="button"
              className={`${editorAction} !block max-w-full !h-auto min-h-[25px] text-left wrap-anywhere whitespace-normal focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-grove-green`}
              onClick={() => void open(view)}
            >
              <span className="flex items-center gap-[6px]">
                <ChevronRight size={14} aria-hidden="true" />
                {tr("ファイルを開く", "Open file")}
              </span>{" "}
              <code className="block text-grove-dim">{view.path}</code>
            </button>
          ) : (
            <p>{messages[view.kind]}</p>
          )}
          {view.kind === "found" && view.error && (
            <p role="alert" className={editorError}>
              {view.error}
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
