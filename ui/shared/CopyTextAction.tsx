import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { tr } from "./ja.ts";

export function CopyTextAction({
  text,
  field,
  copyLabel,
  selectLabel,
  copiedMessage,
  selectedMessage,
  reveal,
  className,
  disabled,
}: {
  text: string;
  field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  copyLabel: string;
  selectLabel: string;
  copiedMessage: string;
  selectedMessage: string;
  reveal?: () => void;
  className?: string;
  disabled?: boolean;
}) {
  const feedbackId = useId();
  const copyButton = useRef<HTMLButtonElement>(null);
  const latestCopy = useRef(0);
  const [feedback, setFeedback] = useState<
    "copied" | "selected" | "manual" | "failed"
  >();
  // Grove's Electron window denies the renderer's Clipboard API.
  const selectOnly = /\bElectron\//.test(navigator.userAgent);
  const shortcut = tr(
    "選択したテキストを Ctrl/Cmd+C でコピーできます。",
    "Press Ctrl/Cmd+C to copy selected text.",
  );
  const failure = feedback === "failed";
  const message = failure
    ? tr(
        "コピーできませんでした。もう一度コピーボタンを押してください。",
        "Couldn't copy. Press the copy button again.",
      )
    : feedback === "copied"
      ? copiedMessage
      : selectOnly || feedback !== undefined
        ? shortcut
        : undefined;

  useEffect(() => {
    if (disabled) latestCopy.current++;
  }, [disabled]);

  useEffect(() => {
    const control = field.current;
    if (!control) return;

    function clearSelectionFeedback() {
      setFeedback((current) => (current === "selected" ? "manual" : current));
    }

    const checkSelection = () => {
      if (
        control.selectionStart !== 0 ||
        control.selectionEnd !== control.value.length
      )
        clearSelectionFeedback();
    };

    control.addEventListener("blur", clearSelectionFeedback);
    control.addEventListener("selectionchange", checkSelection);
    return () => {
      control.removeEventListener("blur", clearSelectionFeedback);
      control.removeEventListener("selectionchange", checkSelection);
    };
  }, [field]);

  function selectText() {
    reveal?.();
    const control = field.current;
    if (!control) return;
    control.focus();
    control.select();
    setFeedback("selected");
  }

  async function copyText(button: HTMLButtonElement) {
    if (selectOnly) {
      selectText();
      return;
    }
    const request = ++latestCopy.current;
    const focused = document.activeElement;
    setFeedback(undefined);
    const stillVisible = () =>
      latestCopy.current === request &&
      button.isConnected &&
      !button.closest("[hidden]");

    try {
      await navigator.clipboard.writeText(text);
      if (stillVisible()) setFeedback("copied");
    } catch {
      if (!stillVisible()) return;
      if (focused === document.activeElement) selectText();
      else setFeedback("failed");
    }
  }

  return (
    <>
      <button
        ref={copyButton}
        type="button"
        className={className}
        disabled={disabled}
        aria-describedby={message ? feedbackId : undefined}
        onClick={(event) => void copyText(event.currentTarget)}
      >
        {selectOnly ? selectLabel : copyLabel}
      </button>
      <output
        id={feedbackId}
        className={
          failure
            ? "toast-stack pointer-events-none"
            : "text-grove-dim empty:sr-only"
        }
      >
        {/* フォーカス移動で案内の幅が変わると、押下中のボタンがクリック前に動く。 */}
        {feedback === "selected" && (
          <span className="sr-only">{selectedMessage} </span>
        )}
        {failure ? (
          <span className="toast flex items-start gap-2">
            <span className="min-w-0">{message}</span>
            <button
              type="button"
              className="pointer-events-auto shrink-0"
              aria-label={tr(
                "コピー失敗の通知を閉じる",
                "Dismiss copy failure notification",
              )}
              onClick={() => {
                setFeedback(undefined);
                copyButton.current?.focus();
              }}
            >
              ×
            </button>
          </span>
        ) : (
          message && <span>{message}</span>
        )}
      </output>
    </>
  );
}
