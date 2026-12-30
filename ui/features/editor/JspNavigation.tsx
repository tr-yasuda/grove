import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type { JspBeanResult } from "../../../src/modules/jsp/beanNavigation.ts";
import type { JspReference } from "../../../src/modules/jsp/referenceAttributes.ts";
import type { JspIncludeResult } from "../../../src/modules/jsp/includeNavigation.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronRight, Code, FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { textVersion } from "./textVersion.ts";

type FoundReference = {
  kind: "found";
  location: WorktreeLocation;
  error?: string;
};
type ReferenceView =
  | { kind: "loading" }
  | Exclude<JspIncludeResult | JspBeanResult, { kind: "found" }>
  | FoundReference;

export function useJspNavigation(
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
    reference: JspReference;
    view: ReferenceView;
  }>();
  const current = result?.context === context ? result : undefined;
  const view = current?.view;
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

  async function search(reference: JspReference) {
    const position = pane.current?.getPosition();
    if (!position) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    const { signal } = request;
    const show = (view: ReferenceView) => {
      if (!signal.aborted) setResult({ context, reference, view });
    };
    show({ kind: "loading" });
    try {
      const sourceVersion = await textVersion(source);
      if (signal.aborted) return;
      const requestId = crypto.randomUUID();
      const cancel = () => {
        const operation =
          reference === "include" ? "cancelJspInclude" : "cancelJspBean";
        void call(operation, session, requestId).catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const reply = await call(
          reference === "include" ? "jspInclude" : "jspBean",
          session,
          path,
          sourceVersion,
          position.lineNumber,
          position.column,
          requestId,
        );
        if (reply.kind !== "found" || "location" in reply) {
          show(reply);
        } else {
          show({
            kind: "found",
            location: {
              session,
              path: reply.path,
              line: 1,
              column: 1,
              version: reply.version,
              sourceFile: { path, version: sourceVersion },
              jspConfigVersion: reply.configVersion,
            },
          });
        }
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    } catch {
      show({ kind: "unreadable" });
    }
  }

  async function open(found: FoundReference, reference: JspReference) {
    const signal = active.current?.signal;
    if (!signal || signal.aborted) return;
    const report = (error: string) => {
      if (!signal.aborted)
        setResult({ context, reference, view: { ...found, error } });
    };
    try {
      const opened = await openLocation(
        found.location,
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
  const actions = {
    include: {
      title: tr("JSP のインクルード先を探す", "Find JSP include"),
      saveFirst: tr(
        "インクルード先を探すにはファイルを保存してください。",
        "Save the file before finding its include.",
      ),
      loading: tr(
        "インクルード先を探しています…",
        "Finding the included file…",
      ),
      noReference: tr(
        "静的 include の file 属性の値にカーソルを置いてください。",
        "Place the cursor in the file value of a static include.",
      ),
      unsupportedTagBody: tr(
        "カスタムタグの本文では静的 include として処理されるか確認できません。",
        "Could not verify that this is a static include inside the custom tag body.",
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
      open: tr("ファイルを開く", "Open file"),
      icon: Code,
    },
    bean: {
      title: tr("JSP の Bean 宣言を探す", "Find JSP bean declaration"),
      saveFirst: tr(
        "Bean 宣言を探すには JSP ファイルを保存してください。",
        "Save the JSP file before finding a bean declaration.",
      ),
      loading: tr("Bean 宣言を探しています…", "Finding the bean declaration…"),
      noReference: tr(
        "jsp:useBean の class または type の完全修飾名にカーソルを置いてください。",
        "Place the cursor in the fully qualified name in the class or type attribute of jsp:useBean.",
      ),
      unsupportedTagBody: tr(
        "この本文の jsp:useBean が実行されるか確認できません。XML 構文では JSP の名前空間と、名前空間のない要素の内側を検索できます。",
        "Could not verify jsp:useBean in this body. In XML syntax, search works inside elements in the JSP namespace or with no namespace.",
      ),
      unreadable: tr(
        "JSP または Java ソースを読み込めませんでした。",
        "Could not read the JSP or Java sources.",
      ),
      timeout: tr(
        "JSP または Java の解析が制限時間を超えました。閉じてから探し直してください。",
        "JSP or Java parsing timed out. Close this panel and search again.",
      ),
      missing: tr(
        "同じモジュールに型の宣言が見つかりません。class または type にパッケージ名を含む名前を指定してください。",
        "No type declaration was found in the same module. Use a package-qualified name in class or type.",
      ),
      open: tr("Java 宣言を開く", "Open Java declaration"),
      icon: FileCode2,
    },
  };
  const sharedMessages = {
    unsupportedEncoding: tr(
      "参照元の文字エンコーディングを UTF-8 として確認できませんでした。",
      "Could not verify that the source encoding is UTF-8.",
    ),
    unsupportedConfiguration: tr(
      "web.xml から JSP の設定を確定できませんでした。対象の設定を確認してください。",
      "Could not determine the JSP settings. Check the relevant rules in web.xml.",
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
    ambiguous: tr(
      "型名に一致する宣言が複数あります。Java ソースを確認してください。",
      "Multiple declarations match the type name. Check the Java sources.",
    ),
    incomplete: tr(
      "一部の Java ソースを確認できませんでした。構文とファイルを確認してください。",
      "Some Java sources could not be checked. Review their syntax and files.",
    ),
    projectTooLarge: tr(
      "このモジュールの Java ソースが解析の上限を超えています。",
      "This module exceeds the Java source analysis limit.",
    ),
    jdk: tr(
      "Java の宣言を探すには JDK 17 以降が必要です。",
      "JDK 17 or later is required to find Java declarations.",
    ),
    outputLimit: tr(
      "Java の解析結果が上限を超えています。",
      "The Java analysis output exceeds its limit.",
    ),
    cancelled: tr(
      "Bean 宣言の検索を中止しました。",
      "The bean declaration search was cancelled.",
    ),
  };

  function toolbar(reference: JspReference) {
    const { title, saveFirst, icon: Icon } = actions[reference];
    const expanded = current?.reference === reference;
    return (
      <button
        type="button"
        className={editorAction}
        aria-label={title}
        aria-expanded={expanded}
        title={dirty ? saveFirst : title}
        disabled={dirty}
        onClick={() => (expanded ? close() : void search(reference))}
      >
        <Icon size={14} aria-hidden="true" />
        <span data-file-action-label className="@max-[640px]:sr-only">
          {title}
        </span>
      </button>
    );
  }

  const labels = actions[current?.reference ?? "include"];
  const messages = { ...sharedMessages, ...labels };
  return {
    includeAction: toolbar("include"),
    beanAction: toolbar("bean"),
    panel: current && view && (
      <section
        ref={panel}
        aria-label={labels.title}
        aria-busy={view.kind === "loading"}
        className={editorPanel}
        tabIndex={-1}
      >
        <div aria-live="polite">
          {view.kind === "loading" ? (
            <output>{labels.loading}</output>
          ) : view.kind === "found" ? (
            <button
              ref={targetButton}
              type="button"
              className={`${editorAction} !block max-w-full !h-auto min-h-[25px] text-left wrap-anywhere whitespace-normal focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-grove-green`}
              onClick={() => void open(view, current.reference)}
            >
              <span className="flex items-center gap-[6px]">
                <ChevronRight size={14} aria-hidden="true" />
                {labels.open}
              </span>{" "}
              <code className="block text-grove-dim">{view.location.path}</code>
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
