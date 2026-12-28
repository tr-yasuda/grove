import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { editorAction, editorPanel } from "../editor/editorStyles.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { tr } from "../../shared/ja.ts";
import {
  MAX_NOTEBOOK_CHARS,
  parseNotebook,
  type Notebook,
  type NotebookOutput,
  type NotebookText,
} from "./notebook.ts";

type Preview = Notebook | { status: "changed" | "unavailable" };
const textStyle =
  "m-0 min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[0.8rem]";

function statusMessage(status: Exclude<Preview["status"], "ready">) {
  switch (status) {
    case "changed":
      return tr(
        "本文が更新されました。表示を更新してください。",
        "The source changed. Refresh the preview.",
      );
    case "invalid":
      return tr(
        "ノートブックの JSON を読み取れません。",
        "Could not read the notebook JSON.",
      );
    case "unsupported":
      return tr(
        "この版のノートブック形式には対応していません。",
        "This notebook format version is unsupported.",
      );
    case "too-large":
      return tr(
        "本文が 200 万文字を超えています。",
        "The source exceeds 2 million characters.",
      );
    case "unavailable":
      return tr(
        "エディターの本文を読み取れません。",
        "Could not read the editor source.",
      );
  }
}

function OutputImage({
  output,
}: {
  output: Extract<NotebookOutput, { kind: "png" }>;
}) {
  const [failed, fail] = useState(false);
  return failed ? (
    <>
      <p className="m-0 text-xs">
        {tr("PNG を表示できません。", "Could not display the PNG.")}
      </p>
      {output.fallback && <OutputText value={output.fallback} />}
    </>
  ) : (
    <img
      alt={tr("記録された PNG 出力", "Recorded PNG output")}
      src={output.source}
      onError={() => fail(true)}
      className="block h-auto max-h-[32vh] max-w-full rounded object-contain"
    />
  );
}

const cellLabels = {
  code: () => tr("コード", "Code"),
  markdown: () => "Markdown",
  raw: () => "Raw",
  unsupported: () => tr("未対応の種類", "Unsupported type"),
};

function OutputText({ value }: { value: NotebookText }) {
  return (
    <>
      <pre className={textStyle}>{value.text}</pre>
      {value.truncated && (
        <p className="mb-0 text-xs text-[#b6c7bd]">
          {tr(
            "出力の残りは省略しています。",
            "The rest of the output is omitted.",
          )}
        </p>
      )}
    </>
  );
}

function RecordedOutput({ output }: { output: NotebookOutput }) {
  if (output.kind === "png")
    return <OutputImage key={output.source} output={output} />;
  if (!("text" in output))
    return (
      <p className="m-0 text-xs">
        {output.kind === "image-unavailable"
          ? tr("PNG を表示できません。", "Could not display the PNG.")
          : tr("未対応の出力です。", "Unsupported output.")}
      </p>
    );
  return (
    <>
      {output.kind !== "text" && (
        <div className="text-xs text-[#b6c7bd]">{output.kind}</div>
      )}
      <OutputText value={output.text} />
    </>
  );
}

function NotebookCells({
  notebook,
}: {
  notebook: Extract<Notebook, { status: "ready" }>;
}) {
  if (!notebook.cells.length)
    return <p>{tr("セルがありません。", "The notebook has no cells.")}</p>;

  return (
    <>
      {notebook.cells.some(
        (cell) => cell.outputs.length || cell.outputsOmitted,
      ) && (
        <p className="mt-0 text-xs text-[#b6c7bd]">
          {tr(
            "JSON に含まれる出力は、現在のコードを実行した結果と一致しないことがあります。",
            "The outputs in the JSON may differ from the results of running the current code.",
          )}
        </p>
      )}
      <ol className="m-0 grid list-none gap-2 p-0">
        {notebook.cells.map((cell, index) => (
          <li
            key={index}
            className="min-w-0 rounded border border-grove-line bg-[#111614]"
          >
            <h3 className="m-0 border-b border-grove-line px-3 py-1.5 text-xs font-medium text-[#b6c7bd]">
              {tr(`セル ${index + 1}`, `Cell ${index + 1}`)}
              {" · "}
              {cellLabels[cell.kind]()}
            </h3>
            {cell.source && (
              <div className="px-3 py-2">
                <pre className={textStyle}>{cell.source.text}</pre>
                {cell.source.truncated && (
                  <p className="mb-0 text-xs text-[#b6c7bd]">
                    {tr(
                      "本文の残りは省略しています。",
                      "The rest of the source is omitted.",
                    )}
                  </p>
                )}
              </div>
            )}
            {cell.source === undefined && cell.kind !== "unsupported" && (
              <p className="m-0 px-3 py-2 text-xs">
                {tr(
                  "セルの本文を読み取れません。",
                  "Could not read the cell source.",
                )}
              </p>
            )}
            {(cell.outputs.length > 0 || cell.outputsOmitted) && (
              <div className="border-t border-grove-line px-3 py-2">
                <h4 className="m-0 mb-1 text-xs font-medium text-[#b6c7bd]">
                  {tr("JSON に含まれる出力", "Outputs in the JSON")}
                </h4>
                {cell.outputs.map((output, index) => (
                  <div
                    key={index}
                    className="mt-1 rounded bg-[#19201c] px-2 py-1"
                  >
                    <RecordedOutput output={output} />
                  </div>
                ))}
                {cell.outputsOmitted && (
                  <p className="mb-0 text-xs">
                    {tr(
                      "出力の件数上限に達しました。",
                      "The output count limit was reached.",
                    )}
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {notebook.cellsOmitted && (
        <p className="mb-0 text-xs">
          {tr(
            "セルの件数上限に達しました。",
            "The cell count limit was reached.",
          )}
        </p>
      )}
    </>
  );
}

export default function NotebookPanel({
  editorRef,
  dirty,
  close,
}: {
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>;
  dirty: boolean;
  close: () => void;
}) {
  const focus = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState<Preview>({ status: "unavailable" });
  const refresh = useCallback(() => {
    const model = editorRef.current?.getModel();
    if (!model) {
      setPreview({ status: "unavailable" });
      return;
    }
    const version = model.getVersionId();
    const result: Notebook =
      model.getValueLength() > MAX_NOTEBOOK_CHARS
        ? { status: "too-large" }
        : parseNotebook(model.getValue());
    setPreview(
      editorRef.current?.getModel() === model &&
        model.getVersionId() === version
        ? result
        : { status: "changed" },
    );
  }, [editorRef]);

  useLayoutEffect(() => {
    const pane = editorRef.current;
    const invalidate = () => setPreview({ status: "changed" });
    const content = pane?.onDidChangeModelContent(invalidate);
    const model = pane?.onDidChangeModel(invalidate);
    refresh();
    focus.current?.focus();
    return () => {
      content?.dispose();
      model?.dispose();
    };
  }, [editorRef, refresh]);

  useLayoutEffect(() => {
    const section = focus.current;
    if (!section) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    section.addEventListener("keydown", onEscape);
    return () => section.removeEventListener("keydown", onEscape);
  }, [close]);

  return (
    <section
      ref={focus}
      tabIndex={-1}
      aria-label={tr("ノートブック", "Notebook")}
      className={`${editorPanel} min-w-0`}
      style={{ maxHeight: "50%" }}
    >
      <header className="sticky top-0 mb-2 flex flex-wrap items-center gap-2 bg-[#141b18]">
        <h2 className="m-0 mr-auto text-sm font-semibold">
          {tr("ノートブック", "Notebook")}
        </h2>
        <button type="button" className={editorAction} onClick={refresh}>
          {tr("表示を更新", "Refresh preview")}
        </button>
        <button type="button" className={editorAction} onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </header>
      {preview.status === "ready" ? (
        <>
          {dirty && (
            <p className="mt-0 text-xs text-[#b6c7bd]">
              {tr(
                "セルと出力は未保存の JSON から表示しています。",
                "The cells and outputs shown are from the unsaved JSON.",
              )}
            </p>
          )}
          <NotebookCells notebook={preview} />
        </>
      ) : (
        <output className="m-0 block">{statusMessage(preview.status)}</output>
      )}
    </section>
  );
}
