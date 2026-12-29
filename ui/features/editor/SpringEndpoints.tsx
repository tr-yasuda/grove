import { FileAction, restoreFileActionFocus } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  OpenFeignCheckResult,
  SpringMvcCheckResult,
} from "../../../src/modules/java/springHttpChecks.ts";
import { call } from "../../shared/bridge.ts";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { PATH_PARAMETER } from "./httpDraft.ts";
import { RequestDraftForm } from "./RequestDraftForm.tsx";

const MAX_JAVA_BUFFER_CODE_UNITS = 512 * 1024;

const sources = {
  mvc: {
    inspect: "springMvcEndpoints",
    cancel: "cancelSpringMvcEndpoints",
    names: ["Spring MVC のエンドポイント", "Spring MVC endpoints"],
    compact: "Spring MVC",
  },
  openFeign: {
    inspect: "openFeignEndpoints",
    cancel: "cancelOpenFeignEndpoints",
    names: ["OpenFeign の HTTP 下書き", "OpenFeign HTTP drafts"],
    compact: "OpenFeign",
  },
} as const;
type Source = keyof typeof sources;
function sourceTitle(source: Source) {
  const [ja, en] = sources[source].names;
  return tr(ja, en);
}

type Inspection = {
  source: Source;
  model: editor.ITextModel;
  version: number;
  pendingId?: string;
};
type State =
  | SpringMvcCheckResult
  | OpenFeignCheckResult
  | { kind: "loading" | "failed" };

export function useSpringEndpoints(
  path: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const [openPanel, setOpenPanel] = useState<{
    source: Source;
    state: State;
  }>();
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const inspection = useRef<Inspection>(undefined);
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  const offered =
    enabled &&
    /\.java$/i.test(fileName) &&
    !/^(?:module|package)-info\.java$/i.test(fileName);
  const visible = offered && openPanel !== undefined;

  const cancelInspection = useCallback(() => {
    const request = inspection.current;
    inspection.current = undefined;
    if (request?.pendingId)
      void call(sources[request.source].cancel, request.pendingId).catch(
        () => {},
      );
  }, []);

  const dismiss = useCallback(
    (restoreFocus: boolean) => {
      cancelInspection();
      setOpenPanel(undefined);
      if (restoreFocus) restoreFileActionFocus(opener.current);
    },
    [cancelInspection],
  );

  useLayoutEffect(() => {
    const section = panel.current;
    if (!visible || !section) return;
    const pane = editing.current;
    const content = pane?.onDidChangeModelContent(() => dismiss(false));
    const model = pane?.onDidChangeModel(() => dismiss(false));
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      dismiss(true);
    }
    section.addEventListener("keydown", escape);
    section.focus();
    return () => {
      cancelInspection();
      section.removeEventListener("keydown", escape);
      content?.dispose();
      model?.dispose();
    };
  }, [cancelInspection, dismiss, editing, visible]);

  useLayoutEffect(() => {
    const section = panel.current;
    if (section && section === document.activeElement)
      section.querySelector("select")?.focus();
  }, [openPanel]);

  function stillCurrent(request: Inspection) {
    return (
      inspection.current === request &&
      editing.current?.getModel() === request.model &&
      !request.model.isDisposed() &&
      request.model.getVersionId() === request.version
    );
  }

  async function toggle(source: Source, button: HTMLButtonElement) {
    if (openPanel?.source === source) return dismiss(true);
    const pane = editing.current;
    const model = pane?.getModel();
    if (!pane || !model || pane.getRawOptions().readOnly) return;
    cancelInspection();
    opener.current = button;
    panel.current?.focus();
    const request: Inspection = {
      source,
      model,
      version: model.getVersionId(),
    };
    inspection.current = request;
    const setState = (state: State) => setOpenPanel({ source, state });
    if (model.getValueLength() > MAX_JAVA_BUFFER_CODE_UNITS) {
      setState({ kind: "tooLarge" });
      return;
    }
    request.pendingId = crypto.randomUUID();
    setState({ kind: "loading" });
    try {
      const result = await call(
        sources[source].inspect,
        request.pendingId,
        model.getValue(),
        fileName,
      );
      if (stillCurrent(request)) setState(result);
    } catch {
      if (stillCurrent(request)) setState({ kind: "failed" });
    } finally {
      request.pendingId = undefined;
    }
  }

  function goToDeclaration(lineNumber: number) {
    const request = inspection.current;
    const pane = editing.current;
    if (!request || !pane || !stillCurrent(request)) return;
    const column =
      request.model.getLineFirstNonWhitespaceColumn(lineNumber) || 1;
    const position = { lineNumber, column };
    pane.layout();
    pane.setPosition(position);
    pane.focus();
    pane.revealPositionInCenter(position);
    pane.render(true);
  }

  if (!offered) return {};
  const title = openPanel && sourceTitle(openPanel.source);
  const state = openPanel?.state;
  const feign = openPanel?.source === "openFeign";
  return {
    toolbar: (["mvc", "openFeign"] as const).map((source) => {
      const action = sources[source];
      const label = sourceTitle(source);
      return (
        <FileAction key={source} terms={action.names.join(" ")}>
          <button
            type="button"
            className={editorAction}
            title={label}
            aria-label={label}
            aria-expanded={openPanel?.source === source}
            onClick={(event) => void toggle(source, event.currentTarget)}
          >
            <FileCode2
              size={14}
              aria-hidden="true"
              className="hidden @min-[700px]:inline"
            />
            <span data-file-action-abbreviation className="@min-[700px]:hidden">
              {action.compact}
            </span>
            <span data-file-action-label className="hidden @min-[700px]:inline">
              {label}
            </span>
          </button>
        </FileAction>
      );
    }),
    panel: state && (
      <section
        aria-label={title}
        tabIndex={-1}
        ref={panel}
        className={`${editorPanel} @container max-h-[62%]! focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-[#84ba96]`}
      >
        <div className="mb-2 flex items-center justify-between gap-2">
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
        {state.kind === "loading" && (
          <output>{tr("宣言を調べています…", "Reading declarations…")}</output>
        )}
        {state.kind === "endpoints" &&
          (state.endpoints.length === 0 ? (
            <p className="m-0">
              {feign
                ? tr(
                    "下書きにできるメソッドが見つかりません。@FeignClient とマッピングの明示インポート、パスの指定を確認してください。",
                    "No client methods can be drafted. Check the explicit FeignClient and mapping imports and paths.",
                  )
                : tr(
                    "下書きにできる宣言が見つかりません。Spring の明示インポートとパスの指定を確認してください。",
                    "No declarations can be drafted. Check the explicit Spring imports and paths.",
                  )}
            </p>
          ) : (
            <RequestDraftForm
              key={openPanel?.source}
              label={
                feign
                  ? tr("クライアントメソッド", "Client method")
                  : tr("エンドポイント", "Endpoint")
              }
              placeholder={
                feign
                  ? tr("メソッドを選択", "Select a method")
                  : tr("エンドポイントを選択", "Select an endpoint")
              }
              choices={state.endpoints.map((endpoint) => {
                const { line, method, path } = endpoint;
                const parameters =
                  "parameters" in endpoint
                    ? endpoint.parameters
                    : [...path.matchAll(PATH_PARAMETER)].map(([, name]) => ({
                        name,
                        location: "path" as const,
                        type: "string" as const,
                      }));
                return {
                  label: tr(
                    `${method} ${path || "（パス指定なし）"}（${line} 行）`,
                    `${method} ${path || "(no path specified)"} (line ${line})`,
                  ),
                  target: {
                    method,
                    path,
                    parameters,
                    expansion: feign ? "openFeign" : undefined,
                  },
                  goToDeclaration: () => goToDeclaration(line),
                };
              })}
            />
          ))}
        {state.kind === "syntax" && (
          <p role="alert" className="m-0">
            {tr(
              "Java の構文を読み取れません。構文検査で問題を確認してから開き直してください。",
              "Could not parse the Java source. Check it with Check syntax, then reopen this panel.",
            )}
          </p>
        )}
        {state.kind === "tooLarge" && (
          <p role="alert" className="m-0">
            {tr(
              "Java の本文は 512 KiB までです。",
              "The Java buffer is limited to 512 KiB.",
            )}
          </p>
        )}
        {state.kind === "tooMany" && (
          <p role="alert" className="m-0">
            {tr(
              "エンドポイントは 256 件まで表示できます。",
              "The panel supports up to 256 endpoints.",
            )}
          </p>
        )}
        {(state.kind === "busy" || state.kind === "cancelled") && (
          <p role="alert" className="m-0">
            {state.kind === "busy"
              ? tr(
                  "別の解析が終了してから開き直してください。",
                  "Reopen this panel after the other checks finish.",
                )
              : tr(
                  "解析を中断しました。開き直してください。",
                  "The check was cancelled. Reopen this panel.",
                )}
          </p>
        )}
        {state.kind === "failed" && (
          <p role="alert" className="m-0">
            {tr(
              "宣言を調べられません。JDK 17 以降の java を PATH に追加し、開き直してください。",
              "Could not read declarations. Put java from JDK 17 or newer on PATH, then reopen this panel.",
            )}
          </p>
        )}
      </section>
    ),
  };
}
