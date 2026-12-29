import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { tr } from "./ja.ts";
export const ModalNoticeContext = createContext<{
  operation: ReactNode;
  desktop: ReactNode;
}>({ operation: null, desktop: null });

export function Modal({
  title,
  close,
  showOperationNotice = true,
  children,
}: {
  title: string;
  close: () => void;
  showOperationNotice?: boolean;
  children: ReactNode;
}) {
  const holder = useRef<HTMLDialogElement>(null);
  const { operation, desktop } = useContext(ModalNoticeContext);
  const operationNotice = showOperationNotice && operation;
  useLayoutEffect(() => {
    const dialog = holder.current;
    if (!dialog) return;
    const prior = document.activeElement;
    const field =
      dialog.querySelector<HTMLElement>("[data-dialog-initial-focus]") ??
      dialog.querySelector<HTMLElement>(
        "input:not([disabled]):not([hidden]),textarea,select:not([disabled])",
      ) ??
      dialog.querySelector<HTMLElement>(
        "button:not(.backdrop):not(.toast):not([disabled])",
      );
    // Native dialog focus runs synchronously. Set the target before opening
    // so the backdrop never steals the first keystroke or screen-reader focus.
    if (field) field.autofocus = true;
    dialog.showModal();
    if (field && document.activeElement !== field) field.focus();
    return () => {
      dialog.close();
      if (
        prior instanceof HTMLElement &&
        prior.isConnected &&
        (!document.activeElement ||
          document.activeElement === document.body ||
          dialog.contains(document.activeElement))
      )
        prior.focus();
    };
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={holder}
      className="veil"
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          e.currentTarget.parentElement?.closest("dialog[open]")
        )
          e.stopPropagation();
      }}
      onCancel={(e) => {
        e.preventDefault();
        // React propagates cancel to ancestor dialogs even though the native event does not bubble.
        e.stopPropagation();
        close();
      }}
    >
      <button
        type="button"
        className="backdrop"
        aria-label={tr("閉じる", "Close")}
        onClick={close}
      />
      {children}
      {(operationNotice || desktop) && (
        <div className="toast-stack">
          {operationNotice}
          {desktop}
        </div>
      )}
    </dialog>
  );
}
