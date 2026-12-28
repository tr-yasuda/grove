import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { JavaTraceAnalysis } from "./JavaTraceAnalysis.tsx";
import { MAX_JAVA_TRACE_CODE_UNITS, parseJavaTrace } from "./parseJavaTrace.ts";

export function JavaTracePaste({ session }: { session: string }) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  return (
    <section className="mb-3 border-b border-grove-line pb-2">
      <button
        type="button"
        aria-controls={panel}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {tr("Java スタックトレース", "Java stack trace")}
      </button>
      <div id={panel}>{open && <PasteForm session={session} />}</div>
    </section>
  );
}

function PasteForm({ session }: { session: string }) {
  const [trace, setTrace] = useState("");
  const [analysis, setAnalysis] = useState<ReturnType<typeof parseJavaTrace>>();
  const [tooLarge, setTooLarge] = useState(false);
  const traceField = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    traceField.current?.focus();
  }, [analysis]);
  if (analysis)
    return (
      <>
        <button type="button" onClick={() => setAnalysis(undefined)}>
          {tr("本文を編集", "Edit trace text")}
        </button>
        <JavaTraceAnalysis session={session} analysis={analysis} />
      </>
    );

  return (
    <form
      className="mt-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (trace.trim()) setAnalysis(parseJavaTrace(trace));
      }}
    >
      <label className="block">
        {tr("スタックトレースの本文", "Stack trace text")}
        <textarea
          className="my-1 block w-full resize-y rounded border border-grove-line bg-grove-dark p-2 font-mono text-xs"
          ref={traceField}
          maxLength={MAX_JAVA_TRACE_CODE_UNITS}
          rows={5}
          spellCheck={false}
          value={trace}
          onChange={(event) => {
            const value = event.target.value;
            const exceedsLimit = value.length > MAX_JAVA_TRACE_CODE_UNITS;
            setTooLarge(exceedsLimit);
            if (!exceedsLimit) setTrace(value);
          }}
          onPaste={(event) => {
            const { selectionStart, selectionEnd } = event.currentTarget;
            const inserted = event.clipboardData.getData("text").length;
            if (
              trace.length - (selectionEnd - selectionStart) + inserted >
              MAX_JAVA_TRACE_CODE_UNITS
            ) {
              event.preventDefault();
              setTooLarge(true);
            }
          }}
        />
      </label>
      {tooLarge && (
        <p role="alert">
          {tr(
            "貼り付け上限は 256 Ki UTF-16 単位です。対象の例外に絞って貼り付けてください。",
            "The paste limit is 256 Ki UTF-16 code units. Paste the portion with the relevant exception.",
          )}
        </p>
      )}
      <button type="submit" disabled={!trace.trim()}>
        {tr("解析する", "Analyze")}
      </button>
    </form>
  );
}
