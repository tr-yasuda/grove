import { restoreFileActionFocus } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { SpringMvcCheckResult } from "../../../src/modules/java/springMvcChecks.ts";
import { call } from "../../shared/bridge.ts";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction, editorPanel } from "./editorStyles.ts";
import { PATH_PARAMETER } from "./httpDraft.ts";
import { RequestDraftForm } from "./RequestDraftForm.tsx";

const MAX_JAVA_BUFFER_CODE_UNITS = 512 * 1024;

type Inspection = {
  model: editor.ITextModel;
  version: number;
  pendingId?: string;
};
type State = SpringMvcCheckResult | { kind: "loading" | "failed" };

export function useSpringMvcEndpoints(
  path: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
) {
  const [state, setState] = useState<State>();
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const inspection = useRef<Inspection>(undefined);
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  const offered =
    enabled &&
    /\.java$/i.test(fileName) &&
    !/^(?:module|package)-info\.java$/i.test(fileName);
  const visible = offered && state !== undefined;

  const cancelInspection = useCallback(() => {
    const pending = inspection.current?.pendingId;
    inspection.current = undefined;
    if (pending) void call("cancelSpringMvcEndpoints", pending).catch(() => {});
  }, []);

  const dismiss = useCallback(
    (restoreFocus: boolean) => {
      cancelInspection();
      setState(undefined);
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
  }, [state]);

  function stillCurrent(request: Inspection) {
    return (
      inspection.current === request &&
      editing.current?.getModel() === request.model &&
      !request.model.isDisposed() &&
      request.model.getVersionId() === request.version
    );
  }

  async function toggle() {
    if (visible) return dismiss(true);
    const pane = editing.current;
    const model = pane?.getModel();
    if (!pane || !model || pane.getRawOptions().readOnly) return;
    const request: Inspection = { model, version: model.getVersionId() };
    inspection.current = request;
    if (model.getValueLength() > MAX_JAVA_BUFFER_CODE_UNITS) {
      setState({ kind: "tooLarge" });
      return;
    }
    request.pendingId = crypto.randomUUID();
    setState({ kind: "loading" });
    try {
      const result = await call(
        "springMvcEndpoints",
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
  const title = tr("Spring MVC のエンドポイント", "Spring MVC endpoints");
  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        title={title}
        aria-label={title}
        ref={opener}
        aria-expanded={visible}
        onClick={() => void toggle()}
      >
        <FileCode2
          size={14}
          aria-hidden="true"
          className="hidden @min-[700px]:inline"
        />
        <span data-file-action-abbreviation className="@min-[700px]:hidden">
          Spring MVC
        </span>
        <span data-file-action-label className="hidden @min-[700px]:inline">
          {title}
        </span>
      </button>
    ),
    panel: visible && (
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
              {tr(
                "下書きにできる宣言が見つかりません。Spring の明示インポートとパスの指定を確認してください。",
                "No declarations can be drafted. Check the explicit Spring imports and paths.",
              )}
            </p>
          ) : (
            <RequestDraftForm
              label={tr("エンドポイント", "Endpoint")}
              placeholder={tr("エンドポイントを選択", "Select an endpoint")}
              choices={state.endpoints.map(({ line, method, path }) => ({
                label: tr(
                  `${method} ${path}（${line} 行）`,
                  `${method} ${path} (line ${line})`,
                ),
                target: {
                  method,
                  path,
                  parameters: [...path.matchAll(PATH_PARAMETER)].map(
                    ([, name]) => ({
                      name,
                      location: "path",
                      type: "string",
                    }),
                  ),
                },
                goToDeclaration: () => goToDeclaration(line),
              }))}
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
