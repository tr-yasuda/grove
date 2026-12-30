import { observeDomComposition } from "./domComposition.ts";
import { useEffect, useEffectEvent } from "react";
import {
  type Action,
  chord,
  isCompositionKey,
  type shortcuts,
} from "../settings/keyboard.ts";
import type { ShortcutAlias } from "../settings/keyPresets.ts";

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

const occurrenceBindings = new Set(["Ctrl+D", "Ctrl+Shift+L", "Ctrl+F2"]);
// Monaco 0.58 also binds Ctrl+K as the first key of a multi-cursor chord.
const multiCursorBindings = new Set([
  ...occurrenceBindings,
  "Ctrl+K",
  "Alt+Shift+I",
  "Alt+Shift+ArrowUp",
  "Alt+Shift+ArrowDown",
  "Ctrl+Alt+ArrowUp",
  "Ctrl+Alt+ArrowDown",
  "Ctrl+Shift+ArrowUp",
  "Ctrl+Shift+ArrowDown",
  "Escape",
  "Shift+Escape",
]);
const DOUBLE_SHIFT_WINDOW_MS = 400;
type Options = {
  modal: string;
  bindings: typeof shortcuts;
  presetAliases?: readonly ShortcutAlias[];
  action: (command: Action) => void;
  cycleSession: (back: boolean) => void;
  dismiss: () => void;
};
export function useWorkspaceKeys({
  modal,
  bindings,
  presetAliases,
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
      const target =
        event.target instanceof HTMLElement ? event.target : undefined;
      const editorHost = target?.closest(".gc-host");
      const pressedChord = chord(event);
      const multiCursorKey =
        editorHost && multiCursorBindings.has(pressedChord);
      const fileShortcut =
        event.metaKey === mac &&
        event.ctrlKey !== mac &&
        editorHost?.classList.contains("gc-file-host");
      const postfixShortcut =
        fileShortcut &&
        event.altKey &&
        !event.shiftKey &&
        event.key === "Enter";
      if (
        composing ||
        editorHost?.hasAttribute("data-editor-composing") ||
        isCompositionKey(event)
      ) {
        clearShiftPair();
        // A composing key can reach Monaco with a regular keyCode. Leave its
        // default action to the IME so Escape can still dismiss the candidate.
        if (multiCursorKey || postfixShortcut) event.stopPropagation();
        return;
      }
      if (modal || independentDialog()) {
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
      if (editorHost && !event.defaultPrevented) {
        const snippetShortcut =
          fileShortcut && event.altKey && !event.shiftKey && event.key === " ";
        const outlineShortcut =
          fileShortcut &&
          event.shiftKey &&
          !event.altKey &&
          event.key.toLowerCase() === "o";
        const outline = outlineShortcut
          ? editorHost
              .closest(".grove-code")
              ?.querySelector<HTMLButtonElement>("button[data-file-outline]")
          : undefined;
        const command =
          multiCursorKey || outline || snippetShortcut || postfixShortcut
            ? assignedCommand(event)
            : undefined;
        if (command || outline) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (command) runCommand(command);
          else outline?.click();
          return;
        }
        if (
          editorHost.classList.contains("gc-file-host") &&
          occurrenceBindings.has(pressedChord) &&
          target?.closest(".find-widget")
        ) {
          // The embedded Find field has a separate query and search scope.
          event.preventDefault();
          event.stopPropagation();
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
      let command = assignedCommand(event);
      if (!command && presetAliases?.length) {
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          target.closest(
            ".xterm, .gc-host .find-widget, .gc-host[data-editor-composing]",
          )
        )
          return;
        const pressedChord = chord(event);
        command = presetAliases.find(
          ({ binding }) => binding === pressedChord,
        )?.action;
      }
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
    const stopComposition = observeDomComposition(
      beginComposition,
      endComposition,
    );
    window.addEventListener("blur", endComposition, true);
    window.addEventListener("keydown", captureNavigation, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp, true);
    return () => {
      stopComposition();
      window.removeEventListener("blur", endComposition, true);
      window.removeEventListener("keydown", captureNavigation, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp, true);
    };
  }, [modal, bindings, presetAliases]);
}
