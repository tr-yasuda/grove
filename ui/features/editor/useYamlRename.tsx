import {
  editor,
  KeyCode,
  Range,
  type Selection,
} from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { useDismissFileActions } from "./FileActionBar.tsx";
import { EditPreview } from "./EditPreview.tsx";
import { editorAction, editorError } from "./editorStyles.ts";
import {
  applyEditorEdits,
  editsProduceText,
  MAX_TRACKED_EDITS,
} from "./applyEditorEdits.ts";
import RenameWorker from "./yamlRename.worker.ts?worker";
import type {
  YamlRenameRequest,
  YamlRenameResult,
} from "./yamlRenameRequest.ts";

const title = tr("YAML アンカー名を変更", "Rename YAML anchor");
// 既存のアンカー一覧と同じ範囲を解析し、応答しない Worker は停止する。
const maxDocumentLength = 512 * 1024;
const timeoutMs = 3000;
type Props = {
  session: string;
  path: string;
  available: boolean;
  diskText: string;
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
};
type Target = {
  model: editor.ITextModel;
  version: number;
  selection: Selection;
  source: string;
  diskText: string;
};
type Definition = Extract<YamlRenameResult, { kind: "target" }> & {
  line: number;
};
type Plan = { after: string; edits: editor.IIdentifiedSingleEditOperation[] };
const messages = {
  outside: tr(
    "アンカー（&）か参照先のあるエイリアス（*）にカーソルを1つ置いてください。",
    "Place one cursor on an anchor (&) or a resolved alias (*).",
  ),
  invalid: tr(
    "記号 & や * は付けず、空白や [ ] { } , を含まない名前を入力してください。",
    "Enter the name without its & or * prefix. Omit spaces and [ ] { } ,.",
  ),
  conflict: tr(
    "参照先が変わります。別の名前を入力してください。",
    "This would change an alias target. Choose another name.",
  ),
  limit: tr(
    `原稿を短くするか、変更箇所を${MAX_TRACKED_EDITS}件以内にしてください。`,
    `Shorten the document or limit changes to ${MAX_TRACKED_EDITS} occurrences.`,
  ),
  unchanged: tr(
    "現在と違う名前を入力してください。",
    "Enter a different name.",
  ),
  syntax: tr(
    "変更前後の YAML 構文を確認できません。原稿と名前を確認してください。",
    "Check the YAML syntax and name. Both versions must parse.",
  ),
  lineBreak: tr(
    "YAML 1.1 の改行（NEL、LS、PS）を含む原稿では、参照先を確認できないため名前を変更できません。",
    "Cannot verify aliases in documents containing NEL, LS or PS line breaks. The name is unchanged.",
  ),
  failed: tr(
    "解析できませんでした。原稿は変わっていません。",
    "Analysis failed. The document is unchanged.",
  ),
  stale: tr(
    "原稿か選択が変わりました。開き直してください。",
    "Document or selection changed. Reopen the dialog.",
  ),
};
function occurrences(count: number) {
  return count === 1 ? "1 occurrence" : `${count} occurrences`;
}
function composing(pane: editor.IStandaloneCodeEditor) {
  return (
    pane.inComposition ||
    !!pane.getDomNode()?.closest("[data-editor-composing]")
  );
}

export function useYamlRename({
  session,
  path,
  available,
  diskText,
  editorRef,
}: Props) {
  const [view, setView] = useState<Target | keyof typeof messages>();
  const enabled = available && /\.ya?ml$/i.test(path);
  const open = useCallback(() => {
    const pane = editorRef.current;
    const model = pane?.getModel();
    if (
      !enabled ||
      !pane ||
      !model ||
      composing(pane) ||
      pane.getOption(editor.EditorOption.readOnly)
    )
      return;
    const selections = pane.getSelections();
    if (selections?.length !== 1) return setView("outside");
    if (model.getValueLength() > maxDocumentLength) return setView("limit");
    setView({
      model,
      version: model.getVersionId(),
      source: model.getValue(),
      selection: selections[0],
      diskText,
    });
  }, [enabled, editorRef, diskText]);
  useLayoutEffect(() => {
    const pane = editorRef.current;
    if (!enabled || !pane) return;
    const action = pane.addAction({
      id: "grove.yaml.rename",
      label: title,
      keybindings: [KeyCode.F2],
      precondition: "!editorReadonly",
      contextMenuGroupId: "1_modification",
      run: open,
    });
    return () => action.dispose();
  }, [enabled, session, path, editorRef, open]);
  useLayoutEffect(() => () => setView(undefined), [session, path, enabled]);
  function close() {
    setView(undefined);
    const pane = editorRef.current;
    const model = pane?.getModel();
    requestAnimationFrame(() => {
      if (pane === editorRef.current && pane?.getModel() === model)
        pane?.focus();
    });
  }
  return {
    action: enabled && <RenameButton open={open} />,
    panel:
      enabled &&
      view &&
      (typeof view === "string" ? (
        <Modal title={title} close={close}>
          <section className="dialog">
            <h3>{title}</h3>
            <p role="alert">{messages[view]}</p>
            <button onClick={close}>
              {tr("エディターに戻る", "Back to editor")}
            </button>
          </section>
        </Modal>
      ) : (
        <RenameDialog
          target={view}
          path={path}
          editorRef={editorRef}
          diskText={diskText}
          close={close}
        />
      )),
  };
}

function RenameButton({ open }: { open: () => void }) {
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

function RenameDialog({
  target,
  path,
  editorRef,
  diskText,
  close,
}: Pick<Props, "path" | "diskText" | "editorRef"> & {
  target: Target;
  close: () => void;
}) {
  const { model, source, selection } = target;
  const [definition, setDefinition] = useState<Definition>();
  const [name, setName] = useState("");
  const [plan, setPlan] = useState<Plan>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(true);
  const ime = useRef(false);
  function currentEditor() {
    const pane = editorRef.current;
    return pane &&
      pane.getModel() === model &&
      !model.isDisposed() &&
      diskText === target.diskText &&
      model.getVersionId() === target.version &&
      !composing(pane) &&
      !pane.getOption(editor.EditorOption.readOnly) &&
      pane.getSelections()?.length === 1 &&
      pane.getSelection()?.equalsSelection(selection)
      ? pane
      : undefined;
  }
  function requestPreview() {
    if (ime.current || pending || !name || name === definition?.name) return;
    if (!currentEditor()) {
      setError(messages.stale);
      return;
    }
    setError("");
    setPending(true);
  }
  const receive = useEffectEvent((data: YamlRenameResult) => {
    setPending(false);
    if (!currentEditor()) {
      setError(messages.stale);
      return;
    }
    if (data.kind === "target") {
      setDefinition({
        ...data,
        line: model.getPositionAt(data.definition).lineNumber,
      });
      setName(data.name);
    } else if (data.kind === "plan") {
      const edits = data.edits.map(({ start, end }) => ({
        range: Range.fromPositions(
          model.getPositionAt(start),
          model.getPositionAt(end),
        ),
        text: name,
      }));
      setPlan({ after: data.after, edits });
    } else setError(messages[data.kind]);
  });
  useLayoutEffect(() => {
    if (!pending) return;
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function stop() {
      clearTimeout(timer);
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
        worker = undefined;
      }
    }
    function fail() {
      stop();
      setPending(false);
      setError(messages.failed);
    }
    try {
      worker = new RenameWorker();
      worker.onerror = worker.onmessageerror = fail;
      worker.onmessage = ({ data }: MessageEvent<YamlRenameResult>) => {
        stop();
        receive(data);
      };
      timer = setTimeout(fail, timeoutMs);
      worker.postMessage({
        text: source,
        start: model.getOffsetAt(selection.getStartPosition()),
        end: model.getOffsetAt(selection.getEndPosition()),
        maxEdits: MAX_TRACKED_EDITS,
        ...(definition ? { name } : {}),
      } satisfies YamlRenameRequest);
    } catch {
      fail();
    }
    return stop;
  }, [pending, source, model, selection, definition, name]);
  function apply(preview: Plan) {
    const pane = currentEditor();
    if (pane) {
      const edits = preview.edits;
      if (
        editsProduceText(model, edits, preview.after) &&
        applyEditorEdits(pane, model, "yaml-rename", edits)
      ) {
        close();
        return;
      }
    }
    setPlan(undefined);
    setError(messages.stale);
  }
  if (plan)
    return (
      <EditPreview
        title={title}
        beforeLabel={tr("適用前", "Before")}
        afterLabel={tr("適用後", "After")}
        path={path}
        language="yaml"
        editableSource={source}
        editableReplacement={plan.after}
        plannedEdits={plan.edits}
        revealFirstChange
        close={close}
        apply={() => apply(plan)}
      >
        <p className="mt-2 text-xs break-all">
          {tr(
            `変更箇所 ${plan.edits.length} 件`,
            occurrences(plan.edits.length),
          )}{" "}
          · {definition?.name} → {name}
        </p>
      </EditPreview>
    );
  return (
    <Modal
      key={definition ? "form" : "loading"}
      title={title}
      close={() => {
        if (!ime.current) close();
      }}
    >
      <section className="dialog grid w-[min(460px,calc(100vw-1.5rem))]! gap-3 text-sm">
        <h3 className="m-0!">{title}</h3>
        {definition && (
          <>
            <p className="m-0 break-all">
              {tr(
                `文書 ${definition.document}・定義 ${definition.line} 行目・変更 ${definition.count} 件`,
                `Document ${definition.document} · Line ${definition.line} · ${occurrences(definition.count)}`,
              )}
              <br />
              <code>&amp;{definition.name}</code>
            </p>
            <label className="grid gap-1">
              {tr("新しい名前", "New name")}
              <input
                value={name}
                readOnly={pending}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== "Escape") return;
                  if (
                    ime.current ||
                    e.nativeEvent.isComposing ||
                    e.keyCode === 229
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    requestPreview();
                  }
                }}
                onCompositionStart={() => {
                  ime.current = true;
                }}
                onCompositionEnd={() => {
                  ime.current = false;
                }}
                onChange={(e) => {
                  setName(e.target.value);
                  setError("");
                }}
              />
            </label>
          </>
        )}
        {pending && (
          <output>{tr("参照先を確認中…", "Checking aliases…")}</output>
        )}
        {error && (
          <p className={editorError} role="alert">
            {error}
          </p>
        )}
        <div className="bar justify-end">
          <button type="button" onClick={close}>
            {tr("キャンセル", "Cancel")}
          </button>
          {definition && (
            <button
              type="button"
              disabled={pending || !name || name === definition.name}
              className="primary"
              onClick={requestPreview}
            >
              {tr("差分を確認", "Preview changes")}
            </button>
          )}
        </div>
      </section>
    </Modal>
  );
}
