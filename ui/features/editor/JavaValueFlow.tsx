import {
  editor,
  Range,
  type IDisposable,
} from "monaco-editor/editor/editor.api.js";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type {
  JavaValueFlowPoint,
  JavaValueFlowResult,
} from "../../../src/modules/java/javaValueFlowContract.ts";
import { call } from "../../shared/bridge.ts";
import { AccountTree } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import {
  FileAction,
  restoreFileActionFocus,
  useDismissFileActions,
} from "./FileActionBar.tsx";
import {
  editorAction,
  editorLocationRow,
  editorPanel,
} from "./editorStyles.ts";

type Flow = Extract<JavaValueFlowResult, { kind: "flow" }>;
type Message =
  | Exclude<JavaValueFlowResult["kind"], "flow">
  | "busy"
  | "cancelled"
  | "failed"
  | "changed";

type Snapshot = { model: editor.ITextModel; version: number };
type View = { scope: string } & (
  | { kind: "running" }
  | { kind: "result"; snapshot: Snapshot; flow: Flow }
  | { kind: "message"; message: Message }
);

const MAX_SOURCE_BYTES = 512 * 1024;

function statusText(message: Message) {
  switch (message) {
    case "selection":
      return tr(
        "メソッド内のローカル変数か引数の名前にカーソルを置いてください。",
        "Place the caret on the name of a local variable or parameter in a method.",
      );
    case "source-syntax":
      return tr(
        "Java の構文を修正してから調べ直してください。",
        "Fix the Java syntax, then trace again.",
      );
    case "unresolved":
      return tr(
        "このファイルと JDK の型定義で参照先を解決できませんでした。型名や参照先を確認してください。",
        "Could not resolve references using this file and the JDK. Check the type names and references.",
      );
    case "unsupported":
      return tr(
        "このメソッドに、使用先を確認できない Java 構文が含まれています。",
        "This method contains Java syntax the trace cannot follow.",
      );
    case "unreachable":
      return tr(
        "この位置に到達する経路がありません。",
        "There is no path to this location.",
      );
    case "uninitialized":
      return tr(
        "ここでは値が入っていません。代入箇所か読み取る箇所にカーソルを置いてください。",
        "This declaration has no value. Place the caret on an assignment or read.",
      );
    case "limit":
      return tr(
        "本文、メソッドの解析量、または結果が上限を超えました。",
        "The file, analysis, or result exceeded its size limit.",
      );
    case "depth-limit":
      return tr(
        "Java 構文の入れ子が深く、解析できませんでした。",
        "The Java syntax is nested too deeply to analyze.",
      );
    case "jdk":
      return tr(
        "JDK 17 以降の java を PATH に追加してください。",
        "Add java from JDK 17 or later to PATH.",
      );
    case "timeout":
      return tr(
        "Java の解析が時間内に終わりませんでした。",
        "Java analysis timed out.",
      );
    case "busy":
      return tr(
        "実行中の値の解析が終わってから調べ直してください。",
        "Retry after the current value trace finishes.",
      );
    case "cancelled":
      return tr("値の解析を中止しました。", "Value tracing stopped.");
    case "changed":
      return tr(
        "本文が変わりました。調べ直してください。",
        "The file changed. Trace again.",
      );
    case "failed":
      return tr(
        "Java の値を調べられませんでした。JDK と本文を確認してください。",
        "Could not trace the Java value. Check the JDK and file.",
      );
  }
}

function pointLabel(kind: JavaValueFlowPoint["kind"]) {
  switch (kind) {
    case "parameter":
      return tr("引数の宣言", "Parameter");
    case "write":
      return tr("代入", "Assignment");
    case "read":
      return tr("読み取り", "Read");
    case "literal":
      return tr("リテラル", "Literal");
    case "external":
      return tr("解析範囲外から取得", "Value from outside the trace");
    case "argument":
      return tr("渡す値", "Input");
    case "return":
      return tr("戻り値", "Return");
    case "condition":
      return tr("条件", "Condition");
    case "throw":
      return tr("例外", "Throw");
    case "receiver":
      return tr("アクセス先", "Receiver");
    case "store":
      return tr("解析範囲外に代入", "Store outside the trace");
  }
}

export function useJavaValueFlow(
  session: string,
  path: string,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  enabled: boolean,
) {
  const scope = JSON.stringify([session, path, enabled]);
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const active = useRef<string>(undefined);
  const focusPanel = useRef(false);
  const listeners = useRef<IDisposable[]>([]);
  const [view, setView] = useState<View>();
  const visible = enabled && view?.scope === scope ? view : undefined;
  if (view && view.scope !== scope) setView(undefined);
  const name = tr("Java の値をたどる", "Trace Java value");

  function stop() {
    const id = active.current;
    active.current = undefined;
    if (id) void call("cancelJavaValueFlow", id).catch(() => {});
  }

  function clearListeners() {
    for (const listener of listeners.current) listener.dispose();
    listeners.current = [];
  }

  useLayoutEffect(() => {
    return () => {
      stop();
      clearListeners();
    };
  }, [scope]);

  function current(snapshot: Snapshot) {
    return (
      pane.current?.getModel() === snapshot.model &&
      snapshot.model.getVersionId() === snapshot.version
    );
  }

  function show(message: Message) {
    setView({ scope, kind: "message", message });
  }

  async function trace(openedFromAction = false) {
    const codeEditor = pane.current;
    const model = codeEditor?.getModel();
    const caret = codeEditor?.getPosition();
    if (!enabled || !codeEditor || !model || !caret || active.current) return;
    focusPanel.current = openedFromAction;
    const text = model.getValue();
    if (new TextEncoder().encode(text).byteLength > MAX_SOURCE_BYTES) {
      show("limit");
      return;
    }
    const snapshot = { model, version: model.getVersionId() };
    const id = crypto.randomUUID();
    active.current = id;
    clearListeners();
    function invalidate() {
      stop();
      clearListeners();
      show("changed");
    }
    listeners.current = [
      codeEditor.onDidChangeModel(invalidate),
      codeEditor.onDidChangeModelContent(invalidate),
    ];
    setView({ scope, kind: "running" });
    const reply = await call(
      "javaValueFlow",
      id,
      path.split("/").at(-1) ?? path,
      {
        text,
        offset: model.getOffsetAt(caret),
      },
    ).catch((): { kind: "failed" } => ({ kind: "failed" }));
    if (active.current !== id) return;
    active.current = undefined;
    if (!current(snapshot)) {
      invalidate();
      return;
    }
    if (reply.kind === "flow")
      setView({ scope, kind: "result", snapshot, flow: reply });
    else {
      clearListeners();
      show(reply.kind);
    }
  }

  function close() {
    stop();
    clearListeners();
    setView(undefined);
    restoreFileActionFocus(trigger.current);
  }

  function dismissOnEscape(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && !isCompositionKey(event.nativeEvent)) {
      event.stopPropagation();
      close();
    }
  }

  function results(
    direction: string,
    points: JavaValueFlowPoint[],
    empty: string,
  ) {
    if (visible?.kind !== "result") return null;
    const { snapshot } = visible;
    const { model } = snapshot;
    return (
      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="p-0 text-[12px] font-semibold text-[#c3d2cb]">
          {direction}
        </legend>
        {points.length === 0 ? (
          <p className="mt-1 text-[#a8b6ae]">{empty}</p>
        ) : (
          <ul className="my-1 grid list-none gap-1 p-0">
            {points.map((point) => {
              const start = model.getPositionAt(point.start);
              const end = model.getPositionAt(point.end);
              const range = Range.fromPositions(start, end);
              const excerpt = model
                .getValueInRange(
                  Range.fromPositions(
                    start,
                    model.getPositionAt(Math.min(point.end, point.start + 160)),
                  ),
                )
                .replace(/\s+/gu, " ");
              const location = `${start.lineNumber}:${start.column}`;
              return (
                <li key={`${point.kind}-${point.start}-${point.end}`}>
                  <button
                    type="button"
                    className={editorLocationRow}
                    onKeyDown={dismissOnEscape}
                    onClick={() => {
                      if (!current(snapshot) || !pane.current) {
                        show("changed");
                        return;
                      }
                      pane.current.setSelection(range);
                      pane.current.revealRangeInCenterIfOutsideViewport(range);
                      pane.current.focus();
                    }}
                  >
                    <span className="mr-2 text-[#a8b6ae]">
                      {pointLabel(point.kind)} · {location}
                    </span>
                    <code>{excerpt}</code>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </fieldset>
    );
  }

  useLayoutEffect(() => {
    if (visible && focusPanel.current) {
      focusPanel.current = false;
      closeButton.current?.focus();
    }
  }, [visible]);

  return {
    action: (
      <FileAction terms="Java の値をたどる 出どころ 使用先 Trace Java value data flow origins uses">
        {enabled && (
          <TraceAction
            trigger={trigger}
            name={name}
            controls={visible ? panelId : undefined}
            running={visible?.kind === "running"}
            trace={() => {
              void trace(true);
            }}
          />
        )}
      </FileAction>
    ),
    panel: visible && (
      <section id={panelId} aria-label={name} className={editorPanel}>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3">
          {visible.kind === "result" && (
            <code className="min-w-0 font-semibold text-[#e6f0e9]">
              {visible.snapshot.model.getValueInRange(
                Range.fromPositions(
                  visible.snapshot.model.getPositionAt(
                    visible.flow.target.start,
                  ),
                  visible.snapshot.model.getPositionAt(visible.flow.target.end),
                ),
              )}
            </code>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            {visible.kind === "running" ? (
              <button
                type="button"
                className={editorAction}
                onKeyDown={dismissOnEscape}
                onClick={() => {
                  stop();
                  clearListeners();
                  show("cancelled");
                }}
              >
                {tr("中止", "Stop")}
              </button>
            ) : (
              <button
                type="button"
                className={editorAction}
                onKeyDown={dismissOnEscape}
                onClick={() => {
                  void trace();
                }}
              >
                {tr("調べ直す", "Trace again")}
              </button>
            )}
            <button
              type="button"
              ref={closeButton}
              className={editorAction}
              onKeyDown={dismissOnEscape}
              onClick={close}
            >
              {tr("閉じる", "Close")}
            </button>
          </div>
        </div>
        {visible.kind === "running" && (
          <output>
            {tr("値の流れを調べています。", "Tracing value flow…")}
          </output>
        )}
        {visible.kind === "message" && (
          <output>{statusText(visible.message)}</output>
        )}
        {visible.kind === "result" && (
          <>
            <output className="sr-only">
              {tr(
                `出どころ ${visible.flow.origins.length} 件、使用先 ${visible.flow.uses.length} 件。`,
                `${visible.flow.origins.length} origins, ${visible.flow.uses.length} uses.`,
              )}
            </output>
            <p className="m-0 mb-2 text-[11px] leading-4 text-[#a8b6ae]">
              {tr(
                "同じメソッド内の候補です。別々の条件の関係や呼び出し先の中は調べません。",
                "Possible paths within this method. Conditions are separate. Calls mark boundaries.",
              )}
            </p>
            <div className="grid gap-3 @min-[540px]:grid-cols-2">
              {results(
                tr("出どころ", "Origins"),
                visible.flow.origins,
                tr(
                  "このメソッド内に出どころがありません。",
                  "No origins within this method.",
                ),
              )}
              {results(
                tr("使用先", "Uses"),
                visible.flow.uses,
                tr(
                  "このメソッド内に使用先がありません。",
                  "No uses within this method.",
                ),
              )}
            </div>
          </>
        )}
      </section>
    ),
  };
}

function TraceAction({
  trigger,
  name,
  controls,
  running,
  trace,
}: {
  trigger: RefObject<HTMLButtonElement | null>;
  name: string;
  controls?: string;
  running: boolean;
  trace: () => void;
}) {
  const dismiss = useDismissFileActions();
  return (
    <button
      type="button"
      ref={trigger}
      className={editorAction}
      title={name}
      aria-expanded={!!controls}
      aria-controls={controls}
      disabled={running}
      onClick={() => {
        dismiss?.();
        trace();
      }}
    >
      <AccountTree
        size={14}
        aria-hidden="true"
        data-file-action-abbreviation
        className="@min-[540px]:hidden"
      />
      <span data-file-action-label className="@max-[540px]:sr-only">
        {name}
      </span>
    </button>
  );
}
