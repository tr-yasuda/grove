import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { CopyTextAction } from "../../shared/CopyTextAction.tsx";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { editorAction, editorError } from "./editorStyles.ts";
import type { GeneratedXPathResult } from "./generatedXPath.ts";
import XPathWorker from "./xpath.worker.ts?worker";
import { XPATH_TIMEOUT_MS, MAX_XPATH_DOCUMENT_CHARS } from "./xpathQuery.ts";

const title = tr("XPath を生成", "Generate XPath");
const messages = {
  cursor: tr(
    "対象のタグや属性などにカーソルを1つ置いてください。",
    "Place a single caret on a node such as a tag or attribute.",
  ),
  xml: tr("XML の構文を確認してください。", "Check the XML syntax."),
  version: tr(
    "XPath の生成には XML 1.0 の文書を使ってください。",
    "XPath generation requires an XML 1.0 document.",
  ),
  doctype: tr(
    "DOCTYPE を含む XML では生成できません。",
    "Generation requires XML without a DOCTYPE.",
  ),
  "document-limit": tr(
    "XML が大きすぎます。文書を分けてください。",
    "Split the XML into smaller documents.",
  ),
  "expression-limit": tr(
    "生成した式が長すぎます。上位の要素で試してください。",
    "The expression is too long. Try an ancestor element.",
  ),
  unverified: tr(
    "この位置だけを選ぶ式を確認できませんでした。",
    "Could not verify a path to this node alone.",
  ),
  changed: tr(
    "本文またはカーソルが変わりました。閉じてからやり直してください。",
    "The document or caret changed. Close and try again.",
  ),
  timeout: tr(
    "生成が時間内に完了しませんでした。",
    "XPath generation timed out.",
  ),
  unavailable: tr(
    "生成できませんでした。もう一度試してください。",
    "Could not generate XPath. Please try again.",
  ),
};
type View =
  | GeneratedXPathResult
  | { error: keyof typeof messages }
  | { pending: true };
type Editing = RefObject<editor.IStandaloneCodeEditor | null>;

export function useGeneratedXPath(
  session: string,
  path: string,
  available: boolean,
  editing: Editing,
) {
  const [view, setView] = useState<View>();
  const cancel = useRef<(() => void) | undefined>(undefined);
  const reset = useCallback(() => {
    cancel.current?.();
    cancel.current = undefined;
    setView(undefined);
  }, []);
  const open = useCallback(() => {
    const pane = editing.current;
    if (
      !available ||
      !pane ||
      pane.inComposition ||
      pane.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    reset();
    const model = pane.getModel();
    const selections = pane.getSelections();
    if (!model || selections?.length !== 1 || !selections[0].isEmpty()) {
      setView({ error: "cursor" });
      return;
    }
    if (model.getValueLength() > MAX_XPATH_DOCUMENT_CHARS) {
      setView({ error: "document-limit" });
      return;
    }
    const version = model.getVersionId();
    const cursor = model.getOffsetAt(selections[0].getPosition());
    let worker: Worker;
    try {
      worker = new XPathWorker();
    } catch {
      setView({ error: "unavailable" });
      return;
    }
    let running = true;
    const deadline = performance.now() + XPATH_TIMEOUT_MS;
    const timer = setTimeout(
      () => finish({ error: "timeout" }),
      XPATH_TIMEOUT_MS,
    );
    function stop() {
      if (!running) return;
      running = false;
      clearTimeout(timer);
      worker.terminate();
    }
    function changed() {
      stop();
      setView({ error: "changed" });
    }
    function finish(result: View) {
      if (!running) return;
      stop();
      if (
        editing.current !== pane ||
        editing.current?.getModel() !== model ||
        model?.getVersionId() !== version
      )
        setView({ error: "changed" });
      else if (performance.now() >= deadline) setView({ error: "timeout" });
      else setView(result);
    }
    const subscriptions = [
      pane.onDidChangeModel(changed),
      pane.onDidChangeModelContent(changed),
      pane.onDidChangeCursorSelection(changed),
    ];
    worker.onmessage = ({ data }: MessageEvent<GeneratedXPathResult>) =>
      finish(data);
    worker.onmessageerror = worker.onerror = () =>
      finish({ error: "unavailable" });
    setView({ pending: true });
    try {
      worker.postMessage({ text: model.getValue(), cursor });
    } catch {
      finish({ error: "unavailable" });
    }
    cancel.current = () => {
      stop();
      for (const subscription of subscriptions) subscription.dispose();
    };
  }, [available, editing, reset]);
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!available || !pane) return;
    const action = pane.addAction({
      id: "grove.generateXPath",
      label: title,
      contextMenuGroupId: "navigation",
      run: open,
    });
    return () => {
      action.dispose();
      reset();
    };
  }, [session, path, available, editing, open, reset]);
  return {
    action: available && <Trigger open={open} />,
    panel: available && view && (
      <GeneratedXPathDialog
        view={view}
        close={() => {
          flushSync(reset);
          editing.current?.focus();
        }}
      />
    ),
  };
}

function Trigger({ open }: { open: () => void }) {
  const dismiss = useDismissFileActions();
  return (
    <button
      type="button"
      className={editorAction}
      aria-haspopup="dialog"
      onClick={() => {
        open();
        dismiss?.();
      }}
    >
      {title}
    </button>
  );
}

function GeneratedXPathDialog({
  view,
  close,
}: {
  view: View;
  close: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(540px,calc(100vw-1.5rem))]! gap-3 p-4!">
        <h3>{title}</h3>
        {"pending" in view && (
          <output>{tr("式を検証中…", "Verifying expression…")}</output>
        )}
        {"error" in view && (
          <p role="alert" className={editorError}>
            {messages[view.error]}
          </p>
        )}
        {"expression" in view && (
          <>
            <label className="grid min-w-0 gap-1">
              {tr("生成した XPath", "Generated XPath")}
              <textarea
                ref={field}
                className="min-w-0 resize-y rounded border border-grove-line bg-[#121514] px-2 py-1 font-mono text-[#d7dfdb]"
                readOnly
                rows={3}
                value={view.expression}
                spellCheck={false}
              />
            </label>
            <output className="text-xs">
              {tr(
                "編集中の XML で対象の1件だけに一致しました。",
                "Only the selected node matches in the current XML.",
              )}
            </output>
          </>
        )}
        <div className="bar flex-wrap justify-end gap-2">
          <button type="button" onClick={close}>
            {tr("エディターに戻る", "Back to editor")}
          </button>
          {"expression" in view && (
            <CopyTextAction
              field={field}
              text={view.expression}
              className="primary"
              copyLabel={tr("式をコピー", "Copy expression")}
              selectLabel={tr("式を選択", "Select expression")}
              copiedMessage={tr("コピーしました。", "Copied.")}
              selectedMessage={tr("式を選択しました。", "Expression selected.")}
            />
          )}
        </div>
      </section>
    </Modal>
  );
}
