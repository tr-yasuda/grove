import {
  editor,
  Range,
  type Selection,
} from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { applyEditorEdits, editsProduceText } from "./applyEditorEdits.ts";
import { EditPreview } from "./EditPreview.tsx";
import { XmlUnwrapForm, XmlUnwrapSummary } from "./XmlUnwrapForm.tsx";
import { XmlElementForm } from "./XmlElementForm.tsx";
import { XmlAttributeForm } from "./XmlAttributeForm.tsx";
import { editorAction, editorError } from "./editorStyles.ts";
import {
  MAX_XML_EDIT_SOURCE_CHARS,
  type XmlEditFailure,
  type XmlEditRequest,
  type XmlEditResult,
  type XmlEditTarget,
  type XmlEditPreview,
} from "./xmlEditRequest.ts";
import XmlEditWorker from "./xmlEdit.worker.ts?worker";

const XML_EDIT_TIMEOUT_MS = 2_000;

type SelectionTarget = {
  pane: editor.IStandaloneCodeEditor;
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  diskText: string;
  source: string;
  cursor: number;
};

type ViewError = XmlEditFailure | "changed" | "timeout" | "unavailable";
type WorkerResult = XmlEditResult | { kind: ViewError };
type Form = {
  kind: "form";
  target: SelectionTarget;
  options: XmlEditTarget;
  pending?: boolean;
  error?: string;
};
type View =
  | { kind: "loading" }
  | { kind: "error"; error: ViewError }
  | Form
  | { kind: "preview"; target: SelectionTarget; preview: XmlEditPreview };

function errorMessage(error: ViewError) {
  return {
    syntax: tr(
      "現在の本文を XML として解析できません。構文を確認してください。",
      "Could not parse the current buffer as XML. Check its syntax.",
    ),
    version: tr(
      "この操作は XML 1.0 に対応しています。",
      "This action supports XML 1.0.",
    ),
    doctype: tr(
      "DOCTYPE を含む XML はこの操作で編集できません。",
      "This action cannot edit XML containing a DOCTYPE.",
    ),
    cursor: tr(
      "単一のカーソルを対象の開始タグか終了タグに置いてください。",
      "Place a single caret in the opening or closing tag.",
    ),
    sourceLimit: tr(
      "編集前後の本文は 262,144 UTF-16 コード単位まで扱えます。",
      "The buffer before and after editing can contain up to 262,144 UTF-16 code units.",
    ),
    valueLimit: tr(
      "新しい値は 4,096 UTF-16 コード単位まで入力できます。",
      "The new value can contain up to 4,096 UTF-16 code units.",
    ),
    editLimit: tr(
      "一度に変更できる箇所は 512 件までです。対象を絞ってください。",
      "Up to 512 edits can be applied at once. Narrow the scope.",
    ),
    unwrapRoot: tr(
      "ルート要素は外せません。内側のタグにカーソルを置いてください。",
      "The root element must stay. Place the caret on a tag inside it.",
    ),
    unwrapContext: tr(
      "名前空間や xml:lang・xml:space・xml:base が内容に影響するため外せません。対象を絞るか、宣言を残して手動で編集してください。",
      "Removing the tag could change a namespace, xml:lang, xml:space or xml:base. Narrow the scope or edit manually and preserve the declarations.",
    ),
    wrapName: tr(
      "囲む要素名を確認してください。接頭辞は挿入先で宣言済みのものを使います。",
      "Check the wrapper name. Its prefix must be in scope at the insertion point.",
    ),
    wrapNamespace: tr(
      "各要素で同じ名前空間を使えません。共通の接頭辞を使うか、各要素で宣言済みの名前を指定して個別に囲んでください。",
      "Use a prefix bound to the same namespace on all elements, or wrap each separately with a name in scope.",
    ),
    emptyContents: tr(
      "内容のない要素が含まれます。空の要素には「XML の子要素を追加」を使ってください。",
      "An element is empty. Use Add XML child element for empty elements.",
    ),
    childName: tr(
      "子要素名と名前空間の接頭辞を確認してください。",
      "Check the child element name and namespace prefix.",
    ),
    childExists: tr(
      "対象のすべての要素に同名の子要素があります。",
      "All target elements already have this child.",
    ),
    name: tr(
      "属性名と名前空間の接頭辞を確認してください。",
      "Check the attribute name and namespace prefix.",
    ),
    output: tr(
      "変更後の本文を XML として検証できません。値を確認してください。",
      "Could not validate the edited XML. Check the value.",
    ),
    noChange: tr(
      "指定した条件で変わる属性はありません。",
      "No attributes would change with these settings.",
    ),
    changed: tr(
      "本文またはカーソルが変わりました。閉じてからやり直してください。",
      "The buffer or caret changed. Close this dialog and try again.",
    ),
    timeout: tr(
      "XML の解析が時間内に完了しませんでした。",
      "XML analysis timed out.",
    ),
    unavailable: tr(
      "XML の解析を開始できませんでした。もう一度試してください。",
      "Could not start XML analysis. Try again.",
    ),
  }[error];
}

const xmlActions = {
  attributes: {
    title: tr("XML 属性を編集", "Edit XML attributes"),
    previewTitle: tr("XML 属性の変更を確認", "Preview XML attribute edits"),
    sourceId: "grove.xmlAttributes",
  },
  child: {
    title: tr("XML の子要素を追加", "Add XML child element"),
    previewTitle: tr("子要素の追加を確認", "Preview child elements"),
    sourceId: "grove.xmlChild",
  },
  unwrap: {
    title: tr("XML タグを外す", "Unwrap XML tag"),
    previewTitle: tr("タグを外した結果を確認", "Preview unwrapped XML"),
    sourceId: "grove.xmlUnwrap",
  },
  wrap: {
    title: tr("XML 要素を囲む", "Wrap XML element"),
    previewTitle: tr("XML の囲みを確認", "Preview XML wrapping"),
    sourceId: "grove.xmlWrap",
  },
};

export function XmlRefactoring({
  mode,
  path,
  available,
  diskText,
  editorRef,
}: {
  mode: keyof typeof xmlActions;
  path: string;
  available: boolean;
  diskText: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
}) {
  const { title, previewTitle, sourceId } = xmlActions[mode];
  const [view, setView] = useState<View>();
  const cancelRequest = useRef<(() => void) | undefined>(undefined);
  const latest = useRef({ available, diskText });
  useLayoutEffect(() => {
    latest.current = { available, diskText };
  }, [available, diskText]);
  useLayoutEffect(() => () => cancelRequest.current?.(), []);

  function editorIsComposing() {
    return Boolean(
      editorRef.current?.getDomNode()?.closest("[data-editor-composing]"),
    );
  }

  function stillCurrent(target: SelectionTarget) {
    const pane = editorRef.current;
    const selections = pane?.getSelections();
    return (
      latest.current.available &&
      latest.current.diskText === target.diskText &&
      pane === target.pane &&
      pane.getModel() === target.model &&
      !pane.getOption(editor.EditorOption.readOnly) &&
      !editorIsComposing() &&
      target.model.getVersionId() === target.version &&
      selections?.length === 1 &&
      target.selection.equalsSelection(selections[0])
    );
  }

  function close() {
    cancelRequest.current?.();
    setView(undefined);
    const pane = editorRef.current;
    const model = pane?.getModel();
    requestAnimationFrame(() => {
      if (editorRef.current === pane && pane?.getModel() === model)
        pane?.focus();
    });
  }

  function run(
    target: SelectionTarget,
    proposal?: {
      form: Form;
      edit: NonNullable<XmlEditRequest["edit"]>;
    },
  ) {
    const form = proposal?.form;
    cancelRequest.current?.();
    let worker: Worker;
    try {
      worker = new XmlEditWorker();
    } catch {
      setView({ kind: "error", error: "unavailable" });
      return;
    }
    const deadline = performance.now() + XML_EDIT_TIMEOUT_MS;
    const timer = setTimeout(
      () => finish({ kind: "timeout" }),
      XML_EDIT_TIMEOUT_MS,
    );
    function cancel() {
      cancelRequest.current = undefined;
      clearTimeout(timer);
      worker.terminate();
    }
    function finish(result: WorkerResult) {
      if (cancelRequest.current !== cancel) return;
      cancel();
      if (!stillCurrent(target)) {
        setView({ kind: "error", error: "changed" });
      } else if (performance.now() >= deadline) {
        setView({ kind: "error", error: "timeout" });
      } else if (result.kind === "target") {
        setView({ kind: "form", target, options: result });
      } else if (result.kind === "preview") {
        setView({ kind: "preview", target, preview: result });
      } else if (
        form &&
        result.kind !== "changed" &&
        result.kind !== "timeout" &&
        result.kind !== "unavailable"
      ) {
        const reason =
          result.kind === "output" && mode === "unwrap"
            ? tr(
                "タグを外すと正しい XML になりません。対象を絞るか、前後の文字を確認してください。",
                "Removing these tags would make the XML invalid. Narrow the scope or check the surrounding text.",
              )
            : errorMessage(result.kind);
        const error =
          "line" in result
            ? tr(
                `${result.line} 行目　${reason}`,
                `Line ${result.line}: ${reason}`,
              )
            : reason;
        setView({ ...form, pending: false, error });
      } else {
        setView({ kind: "error", error: result.kind });
      }
    }
    cancelRequest.current = cancel;
    worker.onmessage = ({ data }: MessageEvent<XmlEditResult>) => finish(data);
    worker.onmessageerror = worker.onerror = () =>
      finish({ kind: "unavailable" });
    setView(
      form ? { ...form, pending: true, error: undefined } : { kind: "loading" },
    );
    try {
      const request: XmlEditRequest = {
        source: target.source,
        cursor: target.cursor,
        ...(mode === "unwrap" && !proposal ? { inspectUnwrap: true } : {}),
        edit: proposal?.edit,
      };
      worker.postMessage(request);
    } catch {
      finish({ kind: "unavailable" });
    }
  }

  function start() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (
      !available ||
      !pane ||
      !model ||
      pane.getOption(editor.EditorOption.readOnly) ||
      editorIsComposing()
    )
      return;
    const selections = pane.getSelections();
    const selection = selections?.[0];
    if (selections?.length !== 1 || !selection?.isEmpty()) {
      setView({ kind: "error", error: "cursor" });
      return;
    }
    const length = model.getValueLength();
    if (length > MAX_XML_EDIT_SOURCE_CHARS) {
      setView({ kind: "error", error: "sourceLimit" });
      return;
    }
    const source = model.getValue();
    // Monaco stores a file's first BOM separately from the editable offsets.
    if (
      source.startsWith("\uFEFF") &&
      model.getValueLength(undefined, true) > length
    ) {
      setView({ kind: "error", error: "syntax" });
      return;
    }
    run({
      pane,
      model,
      selection,
      diskText,
      version: model.getVersionId(),
      source,
      cursor: model.getOffsetAt(selection.getPosition()),
    });
  }

  function apply({ target, preview }: Extract<View, { kind: "preview" }>) {
    if (stillCurrent(target)) {
      const { pane, model } = target;
      const edits = preview.edits.map(({ from, to, text }) => ({
        range: Range.fromPositions(
          model.getPositionAt(from),
          model.getPositionAt(to),
        ),
        text,
      }));
      if (
        editsProduceText(model, edits, preview.replacement) &&
        applyEditorEdits(pane, model, sourceId, edits)
      ) {
        close();
        return;
      }
    }
    setView({ kind: "error", error: "changed" });
  }

  function renderForm(form: Form) {
    const props = {
      options: form.options,
      pending: form.pending,
      error: form.error,
      clearError: () => setView({ ...form, error: undefined }),
      preview: (edit: NonNullable<XmlEditRequest["edit"]>) => {
        if (stillCurrent(form.target)) run(form.target, { form, edit });
        else setView({ kind: "error", error: "changed" });
      },
      close,
    };
    if (mode === "unwrap")
      return (
        <XmlUnwrapForm
          {...props}
          line={form.target.selection.positionLineNumber}
        />
      );
    return mode === "attributes" ? (
      <XmlAttributeForm {...props} />
    ) : (
      <XmlElementForm mode={mode} {...props} />
    );
  }
  const count =
    view?.kind === "preview"
      ? (view.preview.unwrap?.count ??
        view.preview.wrappedCount ??
        view.preview.edits.length)
      : 0;
  return (
    <>
      <button
        type="button"
        className={editorAction}
        aria-haspopup="dialog"
        disabled={!available}
        onPointerDown={(event) => {
          if (editorIsComposing()) event.preventDefault();
        }}
        onClick={start}
      >
        {title}
      </button>
      {view?.kind === "preview" ? (
        <EditPreview
          title={previewTitle}
          beforeLabel={tr("適用前", "Before")}
          afterLabel={tr("適用後", "After")}
          path={path}
          language="xml"
          editableSource={view.target.source}
          editableReplacement={view.preview.replacement}
          revealFirstChange
          close={close}
          apply={() => apply(view)}
        >
          <p className="mt-2 text-xs">
            {tr(
              `変更する要素 ${count} 件`,
              `${count} ${count === 1 ? "element" : "elements"} to edit`,
            )}
          </p>
          {view.preview.unwrap && (
            <XmlUnwrapSummary summary={view.preview.unwrap} />
          )}
          {mode === "child" && !!view.preview.skippedExisting && (
            <p className="mt-1 text-xs">
              {tr(
                `同名の子要素があるため除外した要素 ${view.preview.skippedExisting} 件`,
                `Skipped because the child already exists: ${view.preview.skippedExisting}`,
              )}
            </p>
          )}
        </EditPreview>
      ) : (
        view && (
          <Modal key={view.kind} title={title} close={close}>
            <section className="dialog w-[min(460px,calc(100vw-1.5rem))]! p-4!">
              <h3>{title}</h3>
              {view.kind === "loading" && (
                <output>{tr("XML を解析中…", "Analyzing XML…")}</output>
              )}
              {view.kind === "error" && (
                <p role="alert" className={editorError}>
                  {errorMessage(view.error)}
                </p>
              )}
              {view.kind === "form" && renderForm(view)}
              {view.kind !== "form" && (
                <div className="bar mt-3 justify-end">
                  <button type="button" onClick={close}>
                    {tr("エディターに戻る", "Back to editor")}
                  </button>
                </div>
              )}
            </section>
          </Modal>
        )
      )}
    </>
  );
}
