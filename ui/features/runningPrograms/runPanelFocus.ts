import { useLayoutEffect, useRef } from "react";
import type { RunningProgram } from "../../../src/modules/runningPrograms/summary.ts";
import { tr } from "../../shared/ja.ts";

export const runChanged = tr(
  "選んだ実行は終了したか、別の実行に切り替わりました。一覧を再読み込みしてください。",
  "The selected run ended or was replaced. Reload the list.",
);
export const runUnavailable = tr(
  "選んだ実行の状態を確認できませんでした。もう一度選んでください。",
  "Could not check the selected run. Choose it again.",
);

export type RunPanelSelection = {
  program: RunningProgram;
  finish: (message?: string) => void;
};

export type RunPanelReply = {
  selection: RunPanelSelection;
  runId?: string;
  phase?: RunningProgram["phase"] | "idle" | "finished";
  failed?: true;
};

export function useRunPanelFocus(
  selection: RunPanelSelection | undefined,
  reply: RunPanelReply | undefined,
) {
  const panel = useRef<HTMLElement>(null);
  const focusAtSelection = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!selection) return;
    focusAtSelection.current = document.activeElement;
    function releaseFocus() {
      focusAtSelection.current = null;
    }
    const interactions = [
      "focusin",
      "pointerdown",
      "keydown",
      "beforeinput",
      "compositionstart",
    ];
    for (const event of interactions)
      document.addEventListener(event, releaseFocus, {
        capture: true,
        once: true,
      });
    return () => {
      for (const event of interactions)
        document.removeEventListener(event, releaseFocus, true);
      releaseFocus();
    };
  }, [selection]);

  useLayoutEffect(() => {
    if (!selection || selection !== reply?.selection) return;
    if (reply.failed) selection.finish(runUnavailable);
    else if (
      reply.runId !== selection.program.executionId ||
      reply.phase === "finished"
    )
      selection.finish(runChanged);
    else if (panel.current) {
      if (
        focusAtSelection.current &&
        document.activeElement === focusAtSelection.current
      )
        panel.current.focus();
      selection.finish();
    }
  }, [selection, reply]);
  return panel;
}
