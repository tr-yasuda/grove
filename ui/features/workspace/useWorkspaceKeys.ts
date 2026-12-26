import { useEffect, useEffectEvent } from "react";
import {
  type Action,
  chord,
  isCompositionKey,
  type shortcuts,
} from "../settings/keyboard.ts";

function focusNextPane(backwards: boolean) {
  const paneSelectors = [
    ".sessions",
    "[data-file-pane], .tree",
    ".activity, [data-github-panel]",
    ".work .canvas",
    ".work .xterm",
  ];
  const focusedIndex = paneSelectors.findIndex((selector) =>
    document.activeElement?.closest(selector),
  );
  const startIndex = focusedIndex < 0 && backwards ? 0 : focusedIndex;
  for (let offset = 1; offset <= paneSelectors.length; offset++) {
    const index =
      (startIndex + (backwards ? -offset : offset) + paneSelectors.length) %
      paneSelectors.length;
    const visiblePane = Array.from(
      document.querySelectorAll(paneSelectors[index]),
    ).find((pane) => pane.getClientRects().length);
    if (!visiblePane) continue;
    // Enter the pending question before the composer. Focus a refusal,
    // never an affirmative decision, when a permission request is visible.
    const field =
      visiblePane.querySelector<HTMLElement>(
        '.ask input:not([readonly]),.ask button[data-decision="decline"]:not(:disabled)',
      ) ??
      visiblePane.querySelector<HTMLElement>(
        "[data-pane-entry]:not(:disabled)",
      ) ??
      visiblePane.querySelector<HTMLElement>(
        '#prompt:not(:disabled), .selected:not(:disabled), .gc-host [role="textbox"]:not([aria-hidden="true"]), textarea:not(:disabled):not([aria-hidden="true"])',
      ) ??
      visiblePane.querySelector<HTMLElement>(
        'button:not(:disabled),[tabindex="0"]:not(:disabled)',
      );
    if (field) {
      field.focus();
      return;
    }
  }
}

const DOUBLE_SHIFT_WINDOW_MS = 400;
type Options = {
  modal: string;
  bindings: typeof shortcuts;
  action: (command: Action) => void;
  cycleSession: (back: boolean) => void;
  dismiss: () => void;
};
export function useWorkspaceKeys({
  modal,
  bindings,
  action,
  cycleSession,
  dismiss,
}: Options) {
  const cycle = useEffectEvent(cycleSession);
  const close = useEffectEvent(dismiss);
  const runCommand = useEffectEvent(action);
  useEffect(() => {
    let previousShiftAt = Number.NEGATIVE_INFINITY,
      shiftOnly = false;
    function clearShiftPair() {
      shiftOnly = false;
      previousShiftAt = Number.NEGATIVE_INFINITY;
    }
    let composing = false;
    function beginComposition() {
      composing = true;
      clearShiftPair();
    }
    function endComposition() {
      composing = false;
      clearShiftPair();
    }
    const independentDialog = () =>
      !modal && !!document.querySelector("dialog[open]");
    const mac = navigator.userAgent.includes("Macintosh");
    function assignedCommand(event: KeyboardEvent) {
      const pressedChord = chord(event);
      if (!pressedChord) return;
      return (Object.keys(bindings) as Action[]).find(
        (candidate) => bindings[candidate] === pressedChord,
      );
    }
    function captureNavigation(event: KeyboardEvent) {
      if (
        composing ||
        isCompositionKey(event) ||
        modal ||
        independentDialog()
      ) {
        clearShiftPair();
        return;
      }
      if (event.key !== "Shift") clearShiftPair();
      else if (
        !event.repeat &&
        (event.ctrlKey || event.altKey || event.metaKey)
      )
        clearShiftPair();
      else if (!event.repeat) shiftOnly = true;
      const fileEditor =
        !event.defaultPrevented &&
        event.metaKey === mac &&
        event.ctrlKey !== mac &&
        event.target instanceof HTMLElement &&
        event.target.closest(".gc-file-host");
      if (fileEditor) {
        const outlineShortcut =
          event.shiftKey && !event.altKey && event.key.toLowerCase() === "o";
        const outline = outlineShortcut
          ? fileEditor
              .closest(".grove-code")
              ?.querySelector<HTMLButtonElement>("button[data-file-outline]")
          : undefined;
        const snippetShortcut =
          event.altKey && !event.shiftKey && event.key === " ";
        const command =
          outline || snippetShortcut ? assignedCommand(event) : undefined;
        if (command || outline) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (command) runCommand(command);
          else outline?.click();
          return;
        }
      }
      if (event.repeat) return;
      if (event.ctrlKey && event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        cycle(event.shiftKey);
        return;
      }
      if (event.key !== "F6" || event.ctrlKey || event.metaKey || event.altKey)
        return;
      event.preventDefault();
      event.stopPropagation();
      focusNextPane(event.shiftKey);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (independentDialog()) return;
      if (
        composing ||
        isCompositionKey(event) ||
        event.repeat ||
        event.defaultPrevented
      )
        return;
      if (event.key === "Escape") {
        close();
        return;
      }
      if (event.key === "Shift") {
        // Shift is tracked during capture, including events consumed by Monaco.
        return;
      }
      clearShiftPair();
      if (modal) return;
      const command = assignedCommand(event);
      if (command) {
        event.preventDefault();
        runCommand(command);
      }
    }
    function handleKeyUp(event: KeyboardEvent) {
      if (composing || isCompositionKey(event) || independentDialog()) {
        clearShiftPair();
        return;
      }
      if (event.key === "Shift" && shiftOnly && !modal) {
        // Use input timestamps even if a busy renderer delivers keyups late.
        const releasedAt = event.timeStamp;
        if (
          releasedAt >= previousShiftAt &&
          releasedAt - previousShiftAt < DOUBLE_SHIFT_WINDOW_MS
        )
          runCommand("Search everywhere");
        previousShiftAt = releasedAt;
        shiftOnly = false;
      }
    }
    window.addEventListener("compositionstart", beginComposition, true);
    window.addEventListener("compositionend", endComposition, true);
    window.addEventListener("blur", endComposition, true);
    window.addEventListener("keydown", captureNavigation, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp, true);
    return () => {
      window.removeEventListener("compositionstart", beginComposition, true);
      window.removeEventListener("compositionend", endComposition, true);
      window.removeEventListener("blur", endComposition, true);
      window.removeEventListener("keydown", captureNavigation, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp, true);
    };
  }, [modal, bindings]);
}
