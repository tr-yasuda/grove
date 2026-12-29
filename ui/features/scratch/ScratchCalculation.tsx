import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import {
  calculateScratch,
  isCalculationScratch,
  readCalculationSource,
  scratchLoadError,
  verifyCalculationVersion,
} from "./calculation.ts";
import { readScratchSummaries, type ScratchSummary } from "./storage.ts";

export const calculationLabel = tr(
  "スクラッチで計算",
  "Calculate with scratch",
);
const textArea =
  "w-full resize-y rounded border border-grove-line bg-[#101412] p-2 font-mono text-xs";

export type CalculationTarget = {
  label: string;
  value: string;
  changed: boolean;
  isCurrent: () => boolean;
  resultStatus: (
    result: string,
  ) => "ready" | "unchanged" | "tooLarge" | "invalidText";
  apply: (result: string) => boolean;
};

type CalculationSource =
  | { target: CalculationTarget; scratch?: never }
  | { scratch: ScratchSummary; target?: never };

export function ScratchCalculation({
  target,
  scratch,
  close,
}: CalculationSource & { close: () => void }) {
  const [notes, setNotes] = useState<ScratchSummary[]>();
  const [selected, setSelected] = useState("");
  const [input, setInput] = useState("");
  const [result, setResult] = useState<string>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"calculate" | "apply">();
  const currentOperation = target?.changed ? undefined : pending;
  const busy = currentOperation !== undefined;
  const operation = useRef<AbortController | undefined>(undefined);
  const closeButton = useRef<HTMLButtonElement>(null);
  const scriptPicker = useRef<HTMLSelectElement>(null);
  const resultField = useRef<HTMLTextAreaElement>(null);
  const copyHelp = useId();
  const composing = useRef(false);
  const note = scratch ?? notes?.find(({ id }) => id === selected);
  const inputValue = target?.value ?? input;
  const showResult = result !== undefined && !target?.changed;
  const resultStatus = showResult ? target?.resultStatus(result) : undefined;

  useEffect(() => {
    if (scratch) return;
    let active = true;
    void readScratchSummaries().then(
      (summaries) => {
        if (active)
          setNotes(
            summaries
              .filter(isCalculationScratch)
              .sort((left, right) => left.name.localeCompare(right.name)),
          );
      },
      () => {
        if (active) setError(scratchLoadError);
      },
    );
    return () => {
      active = false;
    };
  }, [scratch]);

  useLayoutEffect(() => {
    if (notes?.length && document.activeElement === closeButton.current)
      scriptPicker.current?.focus();
  }, [notes]);

  useLayoutEffect(() => () => operation.current?.abort(), []);

  useLayoutEffect(() => {
    if (!target?.changed) return;
    operation.current?.abort();
    operation.current = undefined;
  }, [target?.changed]);

  function closeCalculation() {
    operation.current?.abort();
    close();
  }

  function clearResult() {
    setResult(undefined);
    setError("");
  }

  function startOperation(kind: NonNullable<typeof pending>) {
    const controller = new AbortController();
    operation.current = controller;
    setPending(kind);
    return controller;
  }

  function finishOperation(controller: AbortController) {
    if (controller.signal.aborted) return;
    operation.current = undefined;
    setPending(undefined);
  }

  async function run() {
    if (
      !note ||
      operation.current ||
      composing.current ||
      (target && !target.isCurrent())
    )
      return;
    clearResult();
    const controller = startOperation("calculate");
    try {
      const body = await readCalculationSource(note);
      if (controller.signal.aborted || (target && !target.isCurrent())) return;
      const text = await calculateScratch(body, inputValue, controller.signal);
      if (controller.signal.aborted) return;
      await verifyCalculationVersion(note);
      if (controller.signal.aborted || (target && !target.isCurrent())) return;
      setResult(text);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : scratchLoadError);
    } finally {
      finishOperation(controller);
    }
  }

  async function applyResult(text: string) {
    if (!note || !target || operation.current || !target.isCurrent()) return;
    const controller = startOperation("apply");
    try {
      await verifyCalculationVersion(note);
      if (
        controller.signal.aborted ||
        !target.isCurrent() ||
        target.resultStatus(text) !== "ready"
      )
        return;
      if (target.apply(text)) closeCalculation();
      else {
        setResult(undefined);
        setError(
          tr(
            "結果を置き換えられませんでした。選択範囲を確認してください。",
            "Couldn't replace the text. Check the selection.",
          ),
        );
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setResult(undefined);
        setError(failure instanceof Error ? failure.message : scratchLoadError);
      }
    } finally {
      finishOperation(controller);
    }
  }

  return (
    <Modal title={calculationLabel} close={closeCalculation}>
      <section className="dialog grid w-[min(620px,calc(100vw-1rem))]! gap-3 text-sm">
        <header className="flex flex-wrap justify-between gap-2">
          <h2 className="text-base font-medium">{calculationLabel}</h2>
          <button
            type="button"
            ref={closeButton}
            data-dialog-initial-focus={target ? "" : undefined}
            onClick={closeCalculation}
          >
            {tr("閉じる", "Close")}
          </button>
        </header>
        {scratch ? (
          <p className="break-all">{scratch.name}</p>
        ) : (
          <label className="grid min-w-0 gap-1">
            {tr("JavaScript スクラッチ", "JavaScript scratch note")}
            <select
              ref={scriptPicker}
              className="min-w-0"
              disabled={busy || target.changed || !notes?.length}
              value={selected}
              onChange={(event) => {
                setSelected(event.currentTarget.value);
                clearResult();
              }}
            >
              <option value="" disabled>
                {tr("スクラッチを選択", "Select a scratch note")}
              </option>
              {notes?.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {target && (
          <p className="break-all text-xs text-grove-dim">{target.label}</p>
        )}
        <label className="grid gap-1">
          {tr("渡す値", "Input value")}
          <textarea
            data-dialog-initial-focus={scratch ? "" : undefined}
            className={textArea}
            rows={3}
            value={inputValue}
            readOnly={!!target || busy}
            spellCheck={false}
            onChange={(event) => {
              setInput(event.currentTarget.value);
              clearResult();
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onBlur={() => {
              composing.current = false;
            }}
          />
        </label>
        {target?.changed ? (
          <p role="alert" className="text-[#ffaaa2]">
            {tr(
              "本文または選択範囲が変わりました。閉じてから選び直してください。",
              "The text or selection changed. Close this dialog and select the text again.",
            )}
          </p>
        ) : (
          error && (
            <p role="alert" className="text-[#ffaaa2]">
              {error}
            </p>
          )
        )}
        {showResult && (
          <>
            <label className="grid gap-1">
              {tr("計算結果", "Result")}
              <textarea
                ref={resultField}
                className={textArea}
                rows={3}
                value={result}
                readOnly
                spellCheck={false}
                aria-describedby={copyHelp}
              />
            </label>
            <p id={copyHelp} className="text-xs text-grove-dim">
              {tr(
                "Ctrl/Cmd+C で選択した結果をコピーできます。",
                "Press Ctrl/Cmd+C to copy the selected result.",
              )}
            </p>
          </>
        )}
        {resultStatus === "tooLarge" && (
          <p role="alert" className="text-[#ffaaa2]">
            {tr(
              "置き換え後の本文が上限を超えます。結果を短くしてください。",
              "The replacement would exceed the editor’s size limit. Shorten the result.",
            )}
          </p>
        )}
        {resultStatus === "invalidText" && (
          <p role="alert" className="text-[#ffaaa2]">
            {tr(
              "置き換え後の本文に NUL または不正な Unicode が含まれています。",
              "The replacement would leave a NUL or malformed Unicode in the file.",
            )}
          </p>
        )}
        {notes?.length === 0 && (
          <p>
            {tr(
              "スクラッチで言語を JavaScript にし、calculate(value) を定義して保存してください。",
              "Save a scratch note in JavaScript with a calculate(value) function first.",
            )}
          </p>
        )}
        <footer className="flex flex-wrap items-center justify-end gap-2">
          {!scratch && !notes && !error && !target.changed && (
            <output>
              {tr("スクラッチを読み込み中…", "Loading scratch notes…")}
            </output>
          )}
          {resultStatus === "unchanged" && (
            <output>
              {tr("元の値と同じです。", "The value is unchanged.")}
            </output>
          )}
          {currentOperation === "calculate" && (
            <output>{tr("計算中…", "Calculating…")}</output>
          )}
          {currentOperation === "apply" && (
            <output>
              {tr("保存版を確認中…", "Checking the saved version…")}
            </output>
          )}
          <button
            type="button"
            className={result === undefined ? "primary" : undefined}
            disabled={!note || busy || target?.changed}
            onClick={() => void run()}
          >
            {tr("計算する", "Calculate")}
          </button>
          {showResult && (
            <button
              type="button"
              className={target ? undefined : "primary"}
              onClick={() => {
                resultField.current?.focus();
                resultField.current?.select();
              }}
            >
              {tr("結果を選択", "Select result")}
            </button>
          )}
          {target && showResult && (
            <button
              type="button"
              className="primary"
              disabled={busy || resultStatus !== "ready"}
              onClick={() => void applyResult(result)}
            >
              {tr("置き換える", "Replace")}
            </button>
          )}
        </footer>
      </section>
    </Modal>
  );
}
