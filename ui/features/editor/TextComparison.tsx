import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { ja, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { compareTextsCommand, isCompositionKey } from "../settings/keyboard.ts";
import { ThreeTextComparison } from "./ThreeTextComparison.tsx";
import { ReadOnlyDiff } from "./ReadOnlyDiff.tsx";
import { editorError } from "./editorStyles.ts";

const MAX_TEXT_BYTES = 8 * 1024 * 1024;

const sides = ["left", "right", "third"] as const;
type Side = (typeof sides)[number];
type ComparisonView = "input" | "diff" | "incomplete";
type InputStatus = "idle" | "loading" | "file-type" | "file-read" | "too-large";

function preventDropNavigation(event: DragEvent) {
  const { types } = event.dataTransfer;
  if (types.includes("Files") || types.includes("text/uri-list"))
    event.preventDefault();
}

function normalizedText(text: string) {
  return text.replace(/\r\n?/gu, "\n");
}

function exceedsTextLimit(text: string) {
  return (
    text.length > MAX_TEXT_BYTES ||
    (text.length * 3 > MAX_TEXT_BYTES &&
      new TextEncoder().encode(text).byteLength > MAX_TEXT_BYTES)
  );
}

export function TextComparison({ onClose }: { onClose: () => void }) {
  const [texts, setTexts] = useState({ left: "", right: "", third: "" });
  const [three, setThree] = useState(false);
  const [view, setView] = useState<ComparisonView>("input");
  const onIncomplete = useCallback(() => setView("incomplete"), []);
  const lastInput = useRef<Side>("left");
  const inputFields = useRef<Partial<Record<Side, HTMLTextAreaElement>>>({});
  const back = useRef<HTMLButtonElement>(null);
  const inputId = useId();
  const composing = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const reads = useRef<Partial<Record<Side, symbol>>>({});
  const [status, setStatus] = useState<Record<Side, InputStatus>>({
    left: "idle",
    right: "idle",
    third: "idle",
  });
  const loading =
    status.left === "loading" ||
    status.right === "loading" ||
    status.third === "loading";
  useLayoutEffect(
    () => () => {
      reads.current = {};
    },
    [],
  );
  useLayoutEffect(() => {
    if (confirmDiscard) return;
    if (view === "input") inputFields.current[lastInput.current]?.focus();
    else back.current?.focus();
  }, [view, confirmDiscard, three]);

  const hasInput = !!texts.left || !!texts.right || !!texts.third || loading;
  useLayoutEffect(() => {
    if (!hasInput) return;
    function preventLoss(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [hasInput]);

  function requestClose() {
    if (composing.current) return;
    if (hasInput) setConfirmDiscard(true);
    else onClose();
  }

  function swap() {
    if (composing.current || loading) return;
    setTexts((previous) => ({
      ...previous,
      left: previous.right,
      right: previous.left,
    }));
    setStatus((previous) => ({
      ...previous,
      left: previous.right,
      right: previous.left,
    }));
  }

  function setSideStatus(side: Side, next: InputStatus) {
    setStatus((previous) => ({ ...previous, [side]: next }));
  }

  function updateText(side: Side, text: string) {
    delete reads.current[side];
    const normalized = normalizedText(text);
    if (exceedsTextLimit(normalized)) {
      setSideStatus(side, "too-large");
      return;
    }
    setTexts((previous) => ({ ...previous, [side]: normalized }));
    setSideStatus(side, "idle");
  }

  function drop(side: Side, event: DragEvent<HTMLTextAreaElement>) {
    const data = event.dataTransfer;
    const fileDrop = data.types.includes("Files");
    if (!fileDrop && !data.types.includes("text/plain")) return;
    event.preventDefault();
    event.stopPropagation();
    delete reads.current[side];
    if (!fileDrop) {
      updateText(side, data.getData("text/plain"));
      return;
    }

    const file = data.files[0];
    const entry = data.items[0]?.webkitGetAsEntry?.();
    if (data.files.length !== 1 || !file || entry?.isDirectory) {
      setSideStatus(side, "file-type");
      return;
    }
    void readFile(side, file);
  }

  async function readFile(side: Side, file: File) {
    delete reads.current[side];
    if (file.size > MAX_TEXT_BYTES) {
      setSideStatus(side, "too-large");
      return;
    }

    const request = Symbol();
    reads.current[side] = request;
    setSideStatus(side, "loading");
    try {
      const bytes = await file.arrayBuffer();
      if (reads.current[side] !== request) return;
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes);
      if (text.includes("\0")) {
        delete reads.current[side];
        setSideStatus(side, "file-type");
        return;
      }
      updateText(side, text);
    } catch {
      if (reads.current[side] === request) {
        delete reads.current[side];
        setSideStatus(side, "file-read");
      }
    }
  }

  const statusMessages = {
    idle: "",
    loading: tr("ファイルを読み込み中…", "Reading file…"),
    "file-type": tr(
      "UTF-8 のテキストファイルを1つドロップしてください。",
      "Drop one UTF-8 text file.",
    ),
    "file-read": tr(
      "UTF-8 のテキストとして読み込めませんでした。",
      "Could not read the file as UTF-8 text.",
    ),
    "too-large": tr(
      "片側に入力できるテキストは 8 MiB までです。",
      "Each side can contain up to 8 MiB of text.",
    ),
  };
  const labels = {
    left: tr("左のテキスト", "Left text"),
    right: tr("右のテキスト", "Right text"),
    third: tr("3件目のテキスト", "Third text"),
  };
  const fileLabels = {
    left: tr("左欄のファイルを選択", "Choose file for left input"),
    right: tr("右欄のファイルを選択", "Choose file for right input"),
    third: tr("3件目のファイルを選択", "Choose third file"),
  };
  const title = ja(compareTextsCommand);

  return (
    <Modal title={title} close={requestClose} showOperationNotice={false}>
      <section
        onDragOver={preventDropNavigation}
        onDrop={preventDropNavigation}
        className={`relative flex max-h-[85vh] w-[min(1100px,94vw)] flex-col gap-2 rounded border border-grove-line bg-grove-panel p-3 ${view === "diff" && !three ? "h-[min(660px,85vh)]" : "overflow-auto"}`}
      >
        <header className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{title}</h2>
          <button type="button" onClick={requestClose}>
            {tr("比較を閉じる", "Close comparison")}
          </button>
        </header>
        {view === "input" && (
          <p className="text-grove-dim">
            {tr(
              "各欄にテキストを貼り付けるか、UTF-8 のファイルを選択またはドロップしてください。改行は LF に統一します。",
              "Paste text, choose a UTF-8 file, or drop one into each field. Line breaks are normalized to LF.",
            )}
          </p>
        )}
        <div
          hidden={view !== "input"}
          className={
            view === "input"
              ? `grid min-h-0 gap-3 overflow-auto ${three ? "md:grid-cols-3" : "sm:grid-cols-2"}`
              : ""
          }
        >
          {sides
            .filter((side) => three || side !== "third")
            .map((side) => (
              <div key={side} className="grid min-w-0 gap-1">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <label htmlFor={`${inputId}-${side}`}>{labels[side]}</label>
                  <label className="relative cursor-pointer rounded border border-grove-line px-2 py-1 text-xs focus-within:outline-2 focus-within:outline-grove-green">
                    {tr("ファイルを選択…", "Choose file…")}
                    <input
                      type="file"
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      aria-label={fileLabels[side]}
                      onChange={(event) => {
                        const file = event.currentTarget.files?.[0];
                        if (file) void readFile(side, file);
                        event.currentTarget.value = "";
                      }}
                    />
                  </label>
                </div>
                <textarea
                  id={`${inputId}-${side}`}
                  aria-describedby={
                    status[side] === "idle"
                      ? undefined
                      : `${inputId}-${side}-status`
                  }
                  ref={(field) => {
                    if (field) inputFields.current[side] = field;
                  }}
                  data-dialog-initial-focus={side === "left" ? true : undefined}
                  className="min-h-20 w-full resize-y rounded border border-grove-line bg-grove-dark p-2 font-mono"
                  rows={8}
                  spellCheck={false}
                  value={texts[side]}
                  onFocus={() => {
                    lastInput.current = side;
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Escape" &&
                      (composing.current || isCompositionKey(event.nativeEvent))
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                    }
                  }}
                  onCompositionStart={() => {
                    composing.current = true;
                  }}
                  onCompositionEnd={() => {
                    composing.current = false;
                  }}
                  onChange={(event) =>
                    updateText(side, event.currentTarget.value)
                  }
                  onDragOver={(event) => {
                    const { dataTransfer } = event;
                    if (
                      dataTransfer.types.includes("Files") ||
                      dataTransfer.types.includes("text/plain")
                    ) {
                      event.preventDefault();
                      dataTransfer.dropEffect = "copy";
                    }
                  }}
                  onDrop={(event) => {
                    void drop(side, event);
                  }}
                />
                {status[side] !== "idle" && (
                  <span
                    id={`${inputId}-${side}-status`}
                    role={status[side] === "loading" ? "status" : "alert"}
                    className={
                      status[side] === "loading"
                        ? "text-grove-dim"
                        : editorError
                    }
                  >
                    {statusMessages[status[side]]}
                  </span>
                )}
              </div>
            ))}
        </div>
        {view === "diff" && three && (
          <ThreeTextComparison
            texts={[texts.left, texts.right, texts.third]}
            labels={[labels.left, labels.right, labels.third]}
          />
        )}
        {view === "diff" && !three && (
          <ReadOnlyDiff
            before={texts.left}
            after={texts.right}
            beforeHasBom={false}
            afterHasBom={false}
            language="plaintext"
            originalLabel={labels.left}
            modifiedLabel={labels.right}
            onIncomplete={onIncomplete}
          />
        )}
        {view === "incomplete" && (
          <p role="alert" className={editorError}>
            {tr(
              "差分を最後まで計算できませんでした。入力に戻り、比較する範囲を短くしてください。",
              "Could not finish computing the diff. Return to the inputs and compare a smaller section.",
            )}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {view === "input" && (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                if (composing.current) return;
                lastInput.current = three ? "left" : "third";
                setThree(!three);
              }}
            >
              {three
                ? tr("2件に戻す", "Use two texts")
                : texts.third
                  ? tr("3件目を再表示", "Show third text")
                  : tr("3件目を追加", "Add third text")}
            </button>
          )}
          {view !== "incomplete" && (view === "input" || !three) && (
            <button type="button" disabled={loading} onClick={swap}>
              {tr("左右を入れ替え", "Swap sides")}
            </button>
          )}
          {view === "input" ? (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                if (!composing.current) setView("diff");
              }}
            >
              {tr("比較", "Compare")}
            </button>
          ) : (
            <button type="button" ref={back} onClick={() => setView("input")}>
              {tr("入力に戻る", "Back to input")}
            </button>
          )}
        </div>
        {confirmDiscard && (
          <Modal
            title={tr(
              "比較の入力を破棄しますか？",
              "Discard comparison inputs?",
            )}
            close={() => setConfirmDiscard(false)}
            showOperationNotice={false}
          >
            <section className="dialog">
              <h3>
                {tr("比較の入力を破棄しますか？", "Discard comparison inputs?")}
              </h3>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  data-dialog-initial-focus
                  onClick={() => setConfirmDiscard(false)}
                >
                  {tr("比較へ戻る", "Return to comparison")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    reads.current = {};
                    onClose();
                  }}
                >
                  {tr("入力を破棄", "Discard inputs")}
                </button>
              </div>
            </section>
          </Modal>
        )}
      </section>
    </Modal>
  );
}
