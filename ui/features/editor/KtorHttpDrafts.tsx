import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  KtorRoute,
  KtorRoutesResult,
} from "../../../src/modules/kotlin/ktorRoutesContract.ts";
import { call } from "../../shared/bridge.ts";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { FileAction, restoreFileActionFocus } from "./FileActionBar.tsx";
import { PATH_PARAMETER } from "./httpDraft.ts";
import { RequestDraftForm } from "./RequestDraftForm.tsx";

type KtorRouteFailure = Exclude<KtorRoutesResult, { kind: "routes" }>;
type View =
  | KtorRouteFailure
  | { kind: "loading" }
  | { kind: "routes"; routes: (KtorRoute & { line: number })[] };

function failureMessage(kind: KtorRouteFailure["kind"]) {
  switch (kind) {
    case "sourceSyntax":
      return tr(
        "Kotlin の構文エラーを修正してから開き直してください。",
        "Fix the Kotlin syntax errors and reopen this panel.",
      );
    case "inputLimit":
      return tr(
        "Kotlin の本文は UTF-8 で 1 MiB までです。",
        "Kotlin source is limited to 1 MiB in UTF-8.",
      );
    case "tooManyRoutes":
      return tr(
        "1ファイルで調べられるルートは256件までです。",
        "At most 256 routes can be checked in one file.",
      );
    case "pathLimit":
      return tr(
        "ルートのパスが上限の4,096 UTF-16コード単位を超えています。",
        "A route path exceeds the limit of 4,096 UTF-16 code units.",
      );
    case "trailingSlashPlugin":
      return tr(
        "このファイルは IgnoreTrailingSlash を使っています。稼働中のルートを確認して .http に記述してください。",
        "This file uses IgnoreTrailingSlash. Check the active routes and write the request in .http.",
      );
    case "ambiguousRoot":
      return tr(
        "アプリケーション直下の末尾スラッシュが重複しています。稼働中のルートを確認して .http に記述してください。",
        "The application root has repeated trailing slash selectors. Check the active routes and write the request in .http.",
      );
    case "unavailable":
      return tr(
        "Kotlin/JVM の kotlinc と JDK の java を Grove の PATH に追加してください。",
        "Put Kotlin/JVM kotlinc and JDK java on Grove’s PATH.",
      );
    case "busy":
      return tr(
        "別の Kotlin 解析が終わったら開き直してください。",
        "Reopen this panel after the other Kotlin check finishes.",
      );
    case "temporaryDirectory":
      return tr(
        "作業ツリーの外に一時ディレクトリーを設定してから開き直してください。",
        "Set a temporary directory outside the worktree and reopen this panel.",
      );
    case "timeout":
      return tr(
        "Kotlin の解析が30秒以内に終了しませんでした。",
        "The Kotlin check did not finish within 30 seconds.",
      );
    case "changed":
    case "cancelled":
      return tr(
        "Kotlin の解析を取り消しました。編集できるファイルで開き直してください。",
        "The Kotlin check was cancelled. Open this panel in an editable file.",
      );
    default:
      return tr(
        "Ktor の宣言を解析できませんでした。",
        "Could not read the Ktor declarations.",
      );
  }
}

const MAX_KOTLIN_BUFFER_CODE_UNITS = 1024 * 1024;

type Inspection = {
  id: string;
  model: editor.ITextModel;
  version: number;
  pending: boolean;
};

export function useKtorHttpDrafts(
  session: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const [state, setState] = useState<View>();
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const inspection = useRef<Inspection>(undefined);

  const release = useCallback(() => {
    const request = inspection.current;
    inspection.current = undefined;
    if (request?.pending)
      void call("cancelKtorRoutes", request.id).catch(() => {});
  }, []);
  const dismiss = useCallback(
    (focus: boolean) => {
      release();
      setState(undefined);
      if (focus) restoreFileActionFocus(opener.current);
    },
    [release],
  );
  if (!enabled && state !== undefined) setState(undefined);
  const open = enabled && state !== undefined;
  useLayoutEffect(() => release, [enabled, release, session]);
  useLayoutEffect(() => {
    if (!open) return;
    const section = panel.current;
    const pane = editing.current;
    const content = pane?.onDidChangeModelContent(() => dismiss(false));
    const model = pane?.onDidChangeModel(() => dismiss(false));
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      dismiss(true);
    }
    section?.addEventListener("keydown", escape);
    section?.focus();
    return () => {
      release();
      section?.removeEventListener("keydown", escape);
      content?.dispose();
      model?.dispose();
    };
  }, [open, dismiss, editing, release]);

  useLayoutEffect(() => {
    const section = panel.current;
    if (state?.kind === "routes" && section === document.activeElement)
      section?.querySelector("select")?.focus();
  }, [state]);

  function isCurrent(request: Inspection) {
    return (
      inspection.current === request &&
      editing.current?.getModel() === request.model &&
      !request.model.isDisposed() &&
      request.model.getVersionId() === request.version
    );
  }

  async function inspect() {
    const pane = editing.current;
    const model = pane?.getModel();
    if (!pane || !model || pane.getRawOptions().readOnly || inspection.current)
      return;
    if (model.getValueLength() > MAX_KOTLIN_BUFFER_CODE_UNITS) {
      setState({ kind: "inputLimit" });
      return;
    }
    const request = {
      id: crypto.randomUUID(),
      model,
      version: model.getVersionId(),
      pending: true,
    };
    inspection.current = request;
    setState({ kind: "loading" });
    try {
      const result = await call(
        "inspectKtorRoutes",
        session,
        request.id,
        model.getValue(),
      );
      if (isCurrent(request))
        setState(
          result.kind === "routes"
            ? {
                kind: "routes",
                routes: result.routes.map((route) => ({
                  ...route,
                  line: model.getPositionAt(route.offset).lineNumber,
                })),
              }
            : result,
        );
    } catch {
      if (isCurrent(request)) setState({ kind: "failed" });
    } finally {
      request.pending = false;
    }
  }

  function goToDeclaration(offset: number) {
    const request = inspection.current;
    const pane = editing.current;
    if (!request || !pane || !isCurrent(request)) return;
    const position = request.model.getPositionAt(offset);
    pane.setPosition(position);
    pane.focus();
    pane.revealPositionInCenter(position);
  }

  if (!enabled) return {};
  const paths =
    state?.kind === "routes" ? state.routes.map(({ path }) => path) : [];
  const title = tr("Ktor の HTTP 下書き", "Ktor HTTP drafts");
  return {
    toolbar: (
      <FileAction terms="Ktor の HTTP 下書き Ktor HTTP drafts">
        <button
          ref={opener}
          type="button"
          className={editorAction}
          aria-label={title}
          aria-expanded={open}
          onClick={() => {
            if (open) dismiss(true);
            else void inspect();
          }}
        >
          <FileCode2 size={14} aria-hidden="true" />
          <span data-file-action-label>{title}</span>
        </button>
      </FileAction>
    ),
    panel: open && (
      <section
        ref={panel}
        tabIndex={-1}
        className={`${editorPanel} @container flex max-h-[66%]! flex-col overflow-hidden! focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-[#84ba96]`}
        aria-label={title}
      >
        <div className="mb-2 flex flex-none items-center justify-between gap-2">
          <h2 className="m-0 text-[13px] font-semibold text-[#dceae2]">
            {title}
          </h2>
          <button
            type="button"
            className={editorAction}
            onClick={() => dismiss(true)}
          >
            {tr("閉じる", "Close")}
          </button>
        </div>
        <div className="min-h-0 overflow-auto">
          {state.kind === "loading" ? (
            <output>
              {tr("ルートの宣言を調べています…", "Reading route declarations…")}
            </output>
          ) : state.kind === "routes" ? (
            state.routes.length > 0 ? (
              <RequestDraftForm
                label={tr("ルート候補", "Route candidate")}
                placeholder={tr("ルートを選択", "Select a route")}
                baseHint={tr(
                  "ポートとマウント先のパスを入力してください。候補は現在のファイルの構文から求めます。",
                  "Enter the port and mount path. Candidates come from this file.",
                )}
                fitDraftToContent
                choices={state.routes.map(
                  ({
                    method,
                    path,
                    offset,
                    line,
                    overlappingRouteIndexes,
                  }) => ({
                    label: path
                      ? tr(
                          `${method} ${path}（${line} 行）`,
                          `${method} ${path} (line ${line})`,
                        )
                      : tr(
                          `${method} パス指定なし（${line} 行）`,
                          `${method} (no path specified, line ${line})`,
                        ),
                    target: {
                      method,
                      path,
                      expansion: "ktor",
                      overlappingPaths: overlappingRouteIndexes && {
                        paths,
                        indexes: overlappingRouteIndexes,
                      },
                      parameters: [...path.matchAll(PATH_PARAMETER)].map(
                        ([, name]) => ({
                          name,
                          location: "path",
                          type: "string",
                        }),
                      ),
                    },
                    goToDeclaration: () => goToDeclaration(offset),
                  }),
                )}
              />
            ) : (
              <p className="m-0">
                {tr(
                  "下書きにできるルートが見つかりません。",
                  "No routes can be drafted.",
                )}
              </p>
            )
          ) : (
            <p className="m-0" role="alert">
              {failureMessage(state.kind)}
            </p>
          )}
        </div>
      </section>
    ),
  };
}
