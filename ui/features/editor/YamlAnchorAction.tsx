import type { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorAction } from "./editorStyles.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { YamlAnchorList } from "./YamlAnchorList.tsx";
import type { YamlAnchorIndex, YamlOccurrence } from "./yamlAnchors.ts";

// 入力の複製と構文木を保持するため、他の文書解析と同じく転送前に上限を設ける。
const MAX_YAML_CODE_UNITS = 512 * 1024;
const ANALYSIS_TIMEOUT_MS = 5_000;
type Source = {
  model: editor.ITextModel;
  version: number;
  cursor: number;
  text: string | null;
};
type Result = YamlAnchorIndex | { kind: "failed" };

export function YamlAnchorAction({
  editing,
  waiting,
  jump,
}: {
  jump: (line: number, column: number, length: number) => void;
  editing: RefObject<editor.ICodeEditor | null>;
  waiting: boolean;
}) {
  const title = tr("YAML アンカー", "YAML anchors");
  const dismiss = useDismissFileActions();
  const [source, setSource] = useState<Source>();
  const [result, setResult] = useState<Result>();
  const [attempt, retry] = useState(0);
  const panel = useRef<HTMLElement>(null);

  function open() {
    const pane = editing.current;
    const model = pane?.getModel();
    const position = pane?.getPosition();
    if (
      !model ||
      !position ||
      model.isDisposed() ||
      pane?.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    dismiss?.();
    setResult(undefined);
    setSource({
      model,
      version: model.getVersionId(),
      cursor: model.getOffsetAt(position),
      text:
        model.getValueLength() > MAX_YAML_CODE_UNITS ? null : model.getValue(),
    });
  }

  useLayoutEffect(() => {
    if (!source) return;
    const { model, text } = source;
    const listener = model.onDidChangeContent(() => {
      setSource(undefined);
      setResult(undefined);
    });
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      worker?.terminate();
    }
    function finish(value: Result) {
      if (stopped) return;
      stop();
      setResult(value);
    }
    if (text !== null) {
      const fail = () => finish({ kind: "failed" });
      try {
        worker = new Worker(
          new URL("./yamlAnchors.worker.ts", import.meta.url),
          { type: "module" },
        );
        worker.onmessage = ({ data }: MessageEvent<YamlAnchorIndex>) =>
          finish(data);
        worker.onerror = fail;
        worker.onmessageerror = fail;
        timer = setTimeout(fail, ANALYSIS_TIMEOUT_MS);
        worker.postMessage(text);
      } catch {
        fail();
      }
    }
    return () => {
      listener.dispose();
      stop();
    };
  }, [source, attempt]);

  useLayoutEffect(() => {
    if (result?.kind === "ready")
      panel.current?.querySelector<HTMLElement>("input,select")?.focus();
  }, [result]);

  function close(target?: YamlOccurrence) {
    setSource(undefined);
    setResult(undefined);
    const pane = editing.current;
    const model = pane?.getModel();
    if (
      !source ||
      !pane ||
      !model ||
      model !== source.model ||
      model.isDisposed()
    )
      return;
    if (target && model.getVersionId() === source.version) {
      const start = model.getPositionAt(target.start);
      jump(start.lineNumber, start.column, target.end - target.start);
    }
    requestAnimationFrame(() => {
      if (
        editing.current === pane &&
        pane.getModel() === model &&
        !model.isDisposed()
      )
        pane.focus();
    });
  }

  return (
    <>
      <button
        type="button"
        className={editorAction}
        disabled={waiting}
        onClick={open}
      >
        {title}
      </button>
      {source &&
        createPortal(
          <Modal title={title} close={() => close()}>
            <section
              ref={panel}
              className="dialog flex w-[min(44rem,94vw)] min-w-0 flex-col gap-3 p-4 text-sm"
            >
              <header className="flex flex-wrap items-center gap-2">
                <h2 className="mr-auto text-base font-medium">{title}</h2>
                <button type="button" onClick={() => close()}>
                  {tr("本文に戻る", "Back to editor")}
                </button>
              </header>
              {source.text === null ? (
                <p role="alert">
                  {tr(
                    "本文が解析上限の524,288文字（UTF-16 コード単位）を超えています。",
                    "This file exceeds the limit of 524,288 UTF-16 code units.",
                  )}
                </p>
              ) : !result ? (
                <output>
                  {tr("アンカーを調べています…", "Reading anchors…")}
                </output>
              ) : result.kind === "limit" ? (
                <p role="alert">
                  {tr(
                    "アンカーと参照の合計が10,000件を超えるため、一覧を表示できません。",
                    "There are more than 10,000 anchors and aliases. The list is unavailable.",
                  )}
                </p>
              ) : result.kind === "failed" ? (
                <>
                  <p role="alert">
                    {tr(
                      "アンカーを解析できませんでした。",
                      "Could not read YAML anchors.",
                    )}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setResult(undefined);
                      retry(attempt + 1);
                    }}
                  >
                    {tr("再試行", "Try again")}
                  </button>
                </>
              ) : (
                <YamlAnchorList
                  text={source.text}
                  index={result}
                  cursor={source.cursor}
                  onJump={close}
                />
              )}
            </section>
          </Modal>,
          document.body,
        )}
    </>
  );
}
