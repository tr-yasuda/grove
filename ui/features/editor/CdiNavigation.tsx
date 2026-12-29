import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { restoreFileActionFocus } from "./FileActionBar.tsx";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";

const MAX_SOURCE_CODE_UNITS = 512 * 1024;
type Search = Awaited<ReturnType<typeof call<"searchCdiInjection">>>;
type Candidate = Extract<Search, { kind: "matches" }>["candidates"][number];
type Result =
  | Search
  | { kind: "loading" | "failed" | "unsaved" | "unsupportedText" };
type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  navigation?: AbortController;
};

export function useCdiNavigation(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string,
  dirty: boolean,
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<{
    session: string;
    path: string;
    source: string;
    result: Result;
  }>();
  const [failure, setFailure] = useState("");
  const [opening, setOpening] = useState(false);
  const active = useRef<Request>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const title = tr("CDI の注入先", "CDI injection targets");
  const offered =
    enabled &&
    /(?:^|\/)(?!(?:package|module)-info\.java$)[^/]+\.java$/u.test(path);
  const result =
    offered &&
    view?.session === session &&
    view.path === path &&
    view.source === savedSource
      ? view.result
      : undefined;
  const visible = result !== undefined;
  if (view && !visible) {
    setView(undefined);
    setOpening(false);
  }

  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    request?.navigation?.abort();
    if (request?.pending)
      void call("cancelCdiInjection", session, request.pending).catch(() => {});
  }, [session]);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setView(undefined);
      setOpening(false);
      if (restoreFocus) restoreFileActionFocus(opener.current);
    },
    [cancel],
  );

  useLayoutEffect(() => {
    if (!visible) return;
    const section = panel.current;
    const pane = editorRef.current;
    const content = pane?.onDidChangeModelContent(() => close(false));
    const model = pane?.onDidChangeModel(() => close(false));
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close(true);
    }
    section?.addEventListener("keydown", onEscape);
    section?.focus();
    return () => {
      cancel();
      section?.removeEventListener("keydown", onEscape);
      content?.dispose();
      model?.dispose();
    };
  }, [cancel, close, editorRef, path, visible]);

  function current(request: Request) {
    return (
      active.current === request &&
      editorRef.current?.getModel() === request.model &&
      request.model.getVersionId() === request.version
    );
  }

  async function search() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    const cursor = pane?.getPosition();
    if (!model || !cursor) return;
    cancel();
    setFailure("");
    const show = (result: Result) =>
      setView({ session, path, source: savedSource, result });
    if (dirty) {
      show({ kind: "unsaved" });
      return;
    }
    if (savedSource.length > MAX_SOURCE_CODE_UNITS) {
      show({ kind: "tooLarge" });
      return;
    }
    if (model.getValue() !== savedSource.replace(/^\ufeff/u, "")) {
      show({ kind: "unsupportedText" });
      return;
    }
    const pending = crypto.randomUUID();
    const request: Request = { model, version: model.getVersionId(), pending };
    active.current = request;
    show({ kind: "loading" });
    try {
      const found = await call(
        "searchCdiInjection",
        session,
        path,
        pending,
        savedSource,
        model.getOffsetAt(cursor),
      );
      if (current(request)) show(found);
    } catch {
      if (current(request)) show({ kind: "failed" });
    } finally {
      request.pending = undefined;
    }
  }

  async function go(candidate: Candidate) {
    const request = active.current;
    if (
      !request ||
      !current(request) ||
      request.navigation ||
      result?.kind !== "matches"
    )
      return;
    const navigation = new AbortController();
    request.navigation = navigation;
    setOpening(true);
    setFailure("");
    const report = (message: string) => {
      if (current(request) && !navigation.signal.aborted) setFailure(message);
    };
    try {
      const { path, line, column, version } = candidate;
      if (
        (await openLocation(
          {
            session,
            path,
            line,
            column,
            version,
            javaSnapshot: result.javaSnapshot,
          },
          undefined,
          navigation.signal,
          report,
        )) &&
        current(request)
      )
        close(false);
    } catch {
      report(
        tr(
          "宣言を開けませんでした。再検索してください。",
          "Could not open the declaration. Search again.",
        ),
      );
    } finally {
      request.navigation = undefined;
      if (current(request)) setOpening(false);
    }
  }

  if (!offered) return {};
  return {
    toolbar: (
      <button
        ref={opener}
        type="button"
        className={editorAction}
        title={title}
        aria-label={title}
        aria-expanded={visible}
        onClick={() => (visible ? close(true) : void search())}
      >
        <span data-file-action-abbreviation className="@min-[700px]:hidden">
          CDI
        </span>
        <span data-file-action-label className="hidden @min-[700px]:inline">
          {title}
        </span>
      </button>
    ),
    panel: result && (
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={title}
        className={editorPanel}
      >
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <strong>{title}</strong>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              className={editorAction}
              disabled={opening || result.kind === "loading"}
              onClick={() => void search()}
            >
              {tr("再検索", "Search again")}
            </button>
            <button
              type="button"
              className={editorAction}
              onClick={() => close(true)}
            >
              {tr("閉じる", "Close")}
            </button>
          </div>
        </div>
        {result.kind === "matches" ? (
          <>
            <p className="m-0 break-all">
              {result.type} {result.name}
            </p>
            <p className="m-0 break-all">
              {tr("検索範囲", "Search scope")}{" "}
              <code>{result.javaSnapshot.directory}</code>
            </p>
            <p className="m-0 wrap-anywhere">
              {tr("必要な qualifier", "Required qualifiers")}{" "}
              {result.qualifiers.map(({ type, value }, index) => (
                <span key={type}>
                  {index > 0 && " "}
                  <code>
                    @
                    {type.replace(
                      /^jakarta\.(?:enterprise\.inject|inject)\./u,
                      "",
                    )}
                    {value !== undefined && `(${JSON.stringify(value)})`}
                  </code>
                </span>
              ))}
            </p>
            {result.candidates.length ? (
              <ul
                className="mt-1 grid list-none gap-1 p-0"
                aria-label={tr("注入先の候補", "Injection candidates")}
              >
                {result.candidates.map((candidate) => (
                  <li
                    key={JSON.stringify([
                      candidate.path,
                      candidate.line,
                      candidate.column,
                      candidate.name,
                    ])}
                  >
                    <button
                      type="button"
                      className={`${editorAction} h-auto min-h-[25px] w-full justify-start wrap-anywhere py-1 whitespace-normal text-left`}
                      disabled={opening}
                      onClick={() => void go(candidate)}
                    >
                      <span>
                        <span className="block">{candidate.name}</span>
                        <span className="block">
                          {candidateLabel(candidate.kind)}
                          {availabilityLabel(candidate.reason)}
                        </span>
                        {candidate.path} (
                        {tr(`${candidate.line} 行`, `line ${candidate.line}`)})
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              !result.partial.length && (
                <output className="block">
                  {tr(
                    "検索範囲に一致する候補がありません。",
                    "No matching candidates in the search scope.",
                  )}
                </output>
              )
            )}
            {result.partial.includes("unresolved") && (
              <output className="block">
                {tr(
                  "型または qualifier を確認できない宣言があります。",
                  "Some declarations have unresolved types or qualifiers.",
                )}
              </output>
            )}
            {result.partial.includes("unsupported") && (
              <output className="block">
                {tr(
                  "この検索で照合できない型や qualifier を持つ宣言があります。",
                  "Some declarations use types or qualifiers outside this search’s supported rules.",
                )}
              </output>
            )}
            <p className="mt-1 mb-0">
              {tr(
                "実行時の構成と依存 JAR は検索範囲外です。",
                "Runtime configuration and dependency JARs are outside this search.",
              )}
            </p>
          </>
        ) : (
          <output className="block">{statusText(result.kind)}</output>
        )}
        {failure && (
          <p role="alert" className={editorError}>
            {failure}
          </p>
        )}
      </section>
    ),
  };
}

function candidateLabel(kind: Candidate["kind"]) {
  if (kind === "bean") return tr("Bean クラス", "Bean class");
  if (kind === "method") return tr("producer メソッド", "Producer method");
  return tr("producer フィールド", "Producer field");
}

function availabilityLabel(reason: Candidate["reason"]) {
  switch (reason) {
    case "discovery":
      return tr(" · Bean の発見方式に依存", " · Depends on bean discovery");
    case "activation":
      return tr(
        " · Alternative の有効化に依存",
        " · Depends on alternative activation",
      );
    case "discovery-activation":
      return tr(
        " · Bean の発見と Alternative の有効化に依存",
        " · Depends on bean discovery and alternative activation",
      );
    case "standard":
      return "";
  }
}

function statusText(kind: Exclude<Result["kind"], "matches">) {
  switch (kind) {
    case "loading":
      return tr("Java ソースを検索しています…", "Searching Java sources…");
    case "no-injection":
      return tr(
        "Jakarta CDI の @Inject フィールドまたは引数にカーソルを置いてください。",
        "Place the cursor on a Jakarta CDI @Inject field or parameter.",
      );
    case "unresolved":
      return tr(
        "注入に必要な型または qualifier を検索範囲から確認できません。",
        "The required type or qualifier could not be resolved in this scope.",
      );
    case "unsupported":
      return tr(
        "この注入点の型または qualifier は照合の範囲外です。",
        "The type or qualifier at this injection point is outside this search’s supported rules.",
      );
    case "too-many":
      return tr(
        "候補が検索の表示上限を超えています。",
        "Candidates exceed the display limit.",
      );
    case "outsideRoot":
      return tr(
        "同一モジュールの src/main/java が対象です。",
        "The search covers the current module’s src/main/java.",
      );
    case "syntax":
      return tr(
        "検索範囲に構文エラーがあります。",
        "Java syntax errors prevented the search.",
      );
    case "jdk":
      return tr(
        "解析には JDK 17 以降が必要です。",
        "Analysis requires JDK 17 or later.",
      );
    case "unsaved":
      return tr(
        "変更を保存してから再検索してください。",
        "Save your changes, then search again.",
      );
    case "unsupportedText":
      return tr(
        "エディターと保存済みソースの位置が一致しません。",
        "Editor positions do not match the saved source.",
      );
    case "sourceChanged":
      return tr(
        "保存済みのファイルが変わりました。「変更を再読み込み」してから再検索してください。",
        "The saved file changed. Refresh changes, then search again.",
      );
    case "incomplete":
    case "projectMissingDirectory":
      return tr(
        "検索範囲の Java ソースを読み取れません。",
        "Some Java sources in this scope could not be read.",
      );
    case "tooLarge":
    case "projectTooLarge":
      return tr(
        "Java ソースが検索の上限を超えています。",
        "The Java sources exceed the search limit.",
      );
    case "busy":
      return tr(
        "別の CDI 検索が実行中です。完了後に再検索してください。",
        "Another CDI search is running. Search again after it finishes.",
      );
    case "cancelled":
      return tr(
        "CDI の検索を取り消しました。",
        "The CDI search was cancelled.",
      );
    case "failed":
      return tr(
        "CDI の検索に失敗しました。作業ツリーのファイルを開けることと、JDK を利用できることを確認してから再検索してください。",
        "The CDI search failed. Check that the worktree files and a JDK are available, then search again.",
      );
  }
}
