import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { isCompositionKey } from "../settings/keyboard.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import type { EditorComparisonSource } from "./EditorFileComparison.tsx";
import { ReadOnlyDiff } from "./ReadOnlyDiff.tsx";
import { editorError } from "./editorStyles.ts";
import { language } from "./monaco.ts";

const MAX_PASTED_TEXT_BYTES = 8 * 1024 * 1024;

function exceedsPasteLimit(text: string) {
  return (
    text.length > MAX_PASTED_TEXT_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_PASTED_TEXT_BYTES
  );
}

export const pastedComparisonTitle = tr(
  "貼り付けたテキストと比較",
  "Compare with pasted text",
);

export function PastedComparison({
  path,
  source,
  close,
}: {
  path: string;
  source: EditorComparisonSource & { selection?: string; multiple: boolean };
  close: () => void;
}) {
  const [pasted, setPasted] = useState("");
  const [view, setView] = useState<"input" | "diff" | "incomplete">("input");
  const onIncomplete = useCallback(() => setView("incomplete"), []);
  const [sourceChanged, setSourceChanged] = useState(false);
  const [pasteTooLarge, setPasteTooLarge] = useState(false);
  const [swapped, setSwapped] = useState(false);
  const selection = source.multiple ? undefined : source.selection;
  const [compareSelection, setCompareSelection] = useState(
    selection !== undefined,
  );
  const scopeName = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const changedNotice = useRef<HTMLParagraphElement>(null);
  const showDiff = view !== "input" && !sourceChanged;
  useLayoutEffect(() => {
    const invalidate = () => setSourceChanged(true);
    const modelChanges = source.pane.onDidChangeModel(invalidate);
    const edits = source.pane.onDidChangeModelContent(invalidate);
    if (
      source.pane.getModel() !== source.model ||
      source.model.getVersionId() !== source.version
    )
      invalidate();
    return () => {
      edits.dispose();
      modelChanges.dispose();
    };
  }, [source]);
  useLayoutEffect(() => {
    if (sourceChanged) changedNotice.current?.focus();
    else if (view !== "input") back.current?.focus();
    else input.current?.focus();
  }, [sourceChanged, view]);

  const selected = compareSelection && selection !== undefined;
  const activeText = showDiff
    ? (selected ? selection : source.text).replace(/\r\n?/gu, "\n")
    : "";
  const activeHasBom =
    showDiff &&
    !selected &&
    activeText.startsWith("\uFEFF") &&
    source.model.getValueLength(undefined, true) >
      source.model.getValueLength();
  const activeLabel =
    (selected
      ? tr("選択範囲", "Selection")
      : tr("編集中の全文", "Editor contents")) +
    " · " +
    path;

  const pastedLabel = tr("貼り付けたテキスト", "Pasted text");

  return (
    <Modal title={pastedComparisonTitle} close={close}>
      <section
        className={`relative flex max-h-[78vh] flex-col gap-2 rounded border border-grove-line bg-grove-panel p-3 ${!sourceChanged && view === "diff" ? "h-[min(660px,78vh)] w-[min(1100px,94vw)]" : "w-[min(680px,94vw)]"}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{pastedComparisonTitle}</h2>
          <button type="button" onClick={close}>
            {tr("比較を閉じる", "Close comparison")}
          </button>
        </div>
        {sourceChanged ? (
          <p
            ref={changedNotice}
            className={editorError}
            role="alert"
            tabIndex={-1}
          >
            {tr(
              "エディターの本文が変わりました。Esc で閉じて比較をやり直してください。",
              "The editor text changed. Press Esc to close and restart the comparison.",
            )}
          </p>
        ) : (
          <p className="text-grove-dim">
            {tr(
              "改行を LF に統一して比較します。",
              "Line breaks are normalized to LF for comparison.",
            )}
          </p>
        )}
        {sourceChanged ? null : view === "incomplete" ? (
          <p className={editorError} role="alert">
            {tr(
              "差分を最後まで計算できませんでした。入力に戻り、比較する範囲を短くしてください。",
              "Could not finish computing the diff. Return to the input and compare a smaller section.",
            )}
          </p>
        ) : showDiff ? (
          <ReadOnlyDiff
            onIncomplete={onIncomplete}
            before={swapped ? activeText : pasted}
            after={swapped ? pasted : activeText}
            beforeHasBom={swapped && activeHasBom}
            afterHasBom={!swapped && activeHasBom}
            path={path}
            language={language(path)}
            originalLabel={swapped ? activeLabel : pastedLabel}
            modifiedLabel={swapped ? pastedLabel : activeLabel}
          />
        ) : (
          <>
            {selection !== undefined && (
              <fieldset className="flex flex-wrap gap-3">
                <legend>
                  {tr("エディターの比較範囲", "Editor comparison scope")}
                </legend>
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    name={scopeName}
                    checked={compareSelection}
                    onChange={() => setCompareSelection(true)}
                  />
                  {tr("選択範囲", "Selection")}
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="radio"
                    name={scopeName}
                    checked={!compareSelection}
                    onChange={() => setCompareSelection(false)}
                  />
                  {tr("エディターの全文", "Entire editor")}
                </label>
              </fieldset>
            )}
            {source.multiple && (
              <p className="text-grove-dim">
                {tr(
                  "カーソルが複数あるため、エディターの全文を比較します。",
                  "The entire editor will be compared because there are multiple cursors.",
                )}
              </p>
            )}
            <label className="grid min-h-0 gap-1">
              {tr("貼り付けるテキスト", "Text to paste")}
              <textarea
                ref={input}
                data-dialog-initial-focus
                className="min-h-16 w-full resize-y rounded border border-grove-line bg-grove-dark p-2 font-mono"
                rows={6}
                spellCheck={false}
                value={pasted}
                onKeyDown={(event) => {
                  if (
                    event.key === "Escape" &&
                    isCompositionKey(event.nativeEvent)
                  ) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                }}
                onPaste={(event) => {
                  const { value, selectionStart, selectionEnd } =
                    event.currentTarget;
                  const inserted = event.clipboardData.getData("text/plain");
                  const candidate =
                    value.slice(0, selectionStart) +
                    inserted +
                    value.slice(selectionEnd);
                  const tooLarge =
                    exceedsPasteLimit(inserted) || exceedsPasteLimit(candidate);
                  if (tooLarge) event.preventDefault();
                  setPasteTooLarge(tooLarge);
                }}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  const tooLarge = exceedsPasteLimit(value);
                  setPasteTooLarge(tooLarge);
                  if (!tooLarge) setPasted(value);
                }}
              />
            </label>
            {pasteTooLarge && (
              <p className={editorError} role="alert">
                {tr(
                  "8 MiB 以下のテキストを貼り付けてください。",
                  "Paste text up to 8 MiB.",
                )}
              </p>
            )}
          </>
        )}
        {!sourceChanged && (
          <div className="flex flex-wrap justify-end gap-2">
            {showDiff ? (
              <>
                {view === "diff" && (
                  <button type="button" onClick={() => setSwapped(!swapped)}>
                    {tr("左右を入れ替え", "Swap sides")}
                  </button>
                )}
                <button
                  type="button"
                  ref={back}
                  onClick={() => setView("input")}
                >
                  {tr("入力に戻る", "Back to input")}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={!pasted || pasteTooLarge}
                onClick={() => setView("diff")}
              >
                {tr("比較", "Compare")}
              </button>
            )}
          </div>
        )}
      </section>
    </Modal>
  );
}
