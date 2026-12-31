import { useDismissFileActions } from "./FileActionBar.tsx";
import { editor, Selection } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { Modal } from "../../shared/Modal.tsx";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";
import { applyEditorEdits } from "./applyEditorEdits.ts";
import ImageWorker from "./markdownInsertImage.worker.ts?worker";
import type { ImageReply } from "./markdownInsertImage.worker.ts";
import type { ImageInsertion } from "./markdownInsertImage.ts";
import { MarkdownImageForm } from "./MarkdownImageForm.tsx";
import { call } from "../../shared/bridge.ts";

const title = tr("Markdown 画像を挿入", "Insert Markdown image");
const selectText = tr(
  "カーソルを1つ置くか、1行の文字を選択してください。",
  "Place one cursor or select text on one line.",
);
const limit = tr(
  "文書または表を分けてから再試行してください。",
  "Split the document or table and retry.",
);
const stale = tr(
  "原稿か選択範囲が変わりました。開き直してください。",
  "The text or selection changed. Reopen this dialog.",
);
const imageFailed = tr(
  "画像を読み込めませんでした。ファイルを確認して再試行してください。",
  "Could not read the image. Check the file and retry.",
);
const failed = tr(
  "位置を確認できませんでした。原稿は変更していません。",
  "Could not verify the position. The document is unchanged.",
);
// 原稿の解析と画像の確認中に操作を長時間待たせない。
const timeoutMs = 10000;
const maxDocumentLength = 512 * 1024;

type Target = {
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  label: string;
  issue: string;
};

export function useMarkdownImageInsertion(
  session: string,
  path: string,
  available: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  files: readonly string[] | undefined,
) {
  const enabled = available && /\.(md|markdown)$/i.test(path);
  const [target, setTarget] = useState<Target>();
  const open = useCallback(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    const selections = pane?.getSelections();
    if (
      !enabled ||
      !pane ||
      pane.inComposition ||
      !model ||
      !selections?.length ||
      pane.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    const selection = selections[0];
    const issue =
      selections.length !== 1 ||
      selection.startLineNumber !== selection.endLineNumber
        ? selectText
        : model.getValueLength() > maxDocumentLength
          ? limit
          : "";
    setTarget({
      model,
      version: model.getVersionId(),
      selection,
      label: issue ? "" : model.getValueInRange(selection),
      issue,
    });
  }, [editing, enabled]);
  useLayoutEffect(() => {
    const pane = editing.current;
    if (!pane || !enabled) return;
    const action = pane.addAction({
      id: "grove.markdown.insertImage",
      label: title,
      contextMenuGroupId: "1_modification",
      precondition: "!editorReadonly",
      run: open,
    });
    return () => {
      action.dispose();
      setTarget(undefined);
    };
  }, [session, path, editing, enabled, open]);
  return {
    action: enabled && <ImageAction open={open} />,
    panel: enabled && target && (
      <ImageDialog
        target={target}
        session={session}
        path={path}
        files={files ?? []}
        editing={editing}
        close={() => {
          // Modal が inert を外してからエディターにフォーカスを戻す。
          flushSync(() => setTarget(undefined));
          if (editing.current?.getModel() === target.model)
            editing.current.focus();
        }}
      />
    ),
  };
}

function ImageAction({ open }: { open: () => void }) {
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

function ImageDialog({
  target,
  session,
  path,
  files,
  editing,
  close,
}: {
  target: Target;
  session: string;
  path: string;
  files: readonly string[];
  editing: RefObject<editor.IStandaloneCodeEditor | null>;
  close: () => void;
}) {
  const [error, setError] = useState(target.issue);
  const [busy, setBusy] = useState(false);
  const errorNotice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (error && !target.issue) errorNotice.current?.focus();
  }, [error, target.issue]);
  const pending = useRef<{ path: string; finish: () => void }>(undefined);
  useLayoutEffect(() => () => pending.current?.finish(), []);
  useLayoutEffect(() => {
    if (!pending.current || files.includes(pending.current.path)) return;
    pending.current.finish();
    setBusy(false);
    setError(
      tr(
        "選んだ画像が一覧から消えました。画像を選び直してください。",
        "The selected image is no longer listed. Choose an image again.",
      ),
    );
  }, [files]);
  const { selection, model, version } = target;
  function current() {
    const pane = editing.current;
    const selections = pane?.getSelections();
    if (
      !pane ||
      pane.getModel() !== model ||
      model.isDisposed() ||
      model.getVersionId() !== version ||
      pane.inComposition ||
      pane.getDomNode()?.closest("[data-editor-composing]") ||
      pane.getOption(editor.EditorOption.readOnly) ||
      selections?.length !== 1 ||
      !selection.equalsSelection(selections[0])
    )
      return;
    return pane;
  }
  function submit(input: Pick<ImageInsertion, "imagePath" | "alt" | "title">) {
    if (pending.current) return;
    if (!current()) {
      setError(stale);
      return;
    }
    if (!files.includes(input.imagePath)) {
      setError(imageFailed);
      return;
    }
    const start = model.getOffsetAt(selection.getStartPosition());
    const end = model.getOffsetAt(selection.getEndPosition());
    let worker: Worker | undefined;
    const timer = setTimeout(
      () =>
        fail(
          tr(
            "画像と挿入位置の確認がタイムアウトしました。原稿は変更していません。",
            "Checking the image and insertion point timed out. The document is unchanged.",
          ),
        ),
      timeoutMs,
    );
    function finish() {
      clearTimeout(timer);
      if (worker) {
        worker.onerror = worker.onmessageerror = null;
        worker.onmessage = null;
        worker.terminate();
      }
      pending.current = undefined;
    }
    function fail(message: string) {
      if (pending.current?.finish !== finish) return;
      finish();
      setBusy(false);
      setError(message);
    }
    async function apply(reply: ImageReply) {
      if (!reply || typeof reply !== "object") {
        fail(failed);
        return;
      }
      if ("issue" in reply) {
        fail(insertionIssue(reply.issue));
        return;
      }
      if (!reply.edit || typeof reply.edit.text !== "string") {
        fail(failed);
        return;
      }
      const { from, to, text } = reply.edit;
      if (from !== start || to !== end || !text || /[\r\n]/.test(text)) {
        fail(failed);
        return;
      }
      if (!current()) {
        fail(stale);
        return;
      }
      try {
        const url = await call("image", session, input.imagePath);
        if (pending.current?.finish !== finish) return;
        if (!/^data:image\/(?:png|jpeg|gif|webp|x-icon);base64,/.test(url))
          throw Error("image");
        const image = new Image();
        image.src = url;
        await image.decode();
      } catch {
        fail(imageFailed);
        return;
      }
      if (pending.current?.finish !== finish) return;
      const pane = current();
      if (!pane) {
        fail(stale);
        return;
      }
      const cursor = selection.getStartPosition().delta(0, text.length);
      if (
        !applyEditorEdits(
          pane,
          model,
          "markdown-image",
          [{ range: selection, text }],
          [Selection.fromPositions(cursor)],
        )
      ) {
        fail(failed);
        return;
      }
      finish();
      close();
    }
    pending.current = { path: input.imagePath, finish };
    setBusy(true);
    setError("");
    try {
      worker = new ImageWorker();
      worker.onerror = worker.onmessageerror = () => fail(failed);
      worker.onmessage = ({ data }: MessageEvent<ImageReply>) => {
        void apply(data);
      };
      worker.postMessage({
        ...input,
        source: model.getValue(),
        documentPath: path,
        start,
        end,
      } satisfies ImageInsertion);
    } catch {
      fail(failed);
    }
  }
  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(480px,calc(100vw-1.5rem))]! min-w-0 grid-cols-1 gap-3 text-sm">
        <h3 className="m-0!">{title}</h3>
        {busy && (
          <output>
            {tr("挿入位置と画像を確認中…", "Checking position and image…")}
          </output>
        )}
        {error && (
          <p
            ref={errorNotice}
            tabIndex={-1}
            className="m-0 text-[#ffaaa2]!"
            role="alert"
          >
            {error}
          </p>
        )}
        {target.issue ? (
          <footer className="flex justify-end">
            <button type="button" onClick={close}>
              {tr("キャンセル", "Cancel")}
            </button>
          </footer>
        ) : (
          <div
            className="min-w-0"
            onChangeCapture={() => setError("")}
            onPasteCapture={() => setError("")}
          >
            <MarkdownImageForm
              files={files}
              initialAlt={target.label}
              busy={busy}
              submit={submit}
              cancel={close}
            />
          </div>
        )}
      </section>
    </Modal>
  );
}

function insertionIssue(issue: string) {
  switch (issue) {
    case "limit":
      return limit;
    case "alt":
    case "title":
      return tr(
        "代替テキストとタイトルは制御文字を含めず、1行で入力してください。",
        "Enter single-line alternative text and title without control characters.",
      );
    case "path":
      return tr(
        "このパスは画像の参照に使えません。ほかの画像を選んでください。",
        "This path cannot be used for an image. Choose another file.",
      );
    default:
      return tr(
        "本文の通常の文字を選ぶか、前後に空行のある段落にカーソルを置いてください。見出しやコード、リンクの中には挿入できません。",
        "Select plain text or place the cursor in a paragraph separated by blank lines. Images cannot be inserted inside headings, code or links.",
      );
  }
}
