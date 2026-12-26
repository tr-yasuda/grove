import { useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import type { Confirmation } from "./confirmation.ts";

type TargetedConfirmation = { repo: string; request: Confirmation };

type Notice = { message: string; error?: boolean };
const pendingSessions = new Set<string>();
const completed = new EventTarget();

export function useGitHubCommands(sessionId: string, refresh: () => void) {
  const alive = useDialogLifetime();
  const pendingConfirmation = useRef<TargetedConfirmation | null>(null);
  const [busy, setBusy] = useState(() => pendingSessions.has(sessionId));
  const [confirmation, setConfirmation] = useState<TargetedConfirmation | null>(
    null,
  );
  const [notice, setNotice] = useState<Notice>();
  useLayoutEffect(() => {
    function finish(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      setBusy(false);
      setNotice(event.detail ?? undefined);
      refresh();
    }
    completed.addEventListener(sessionId, finish);
    return () => completed.removeEventListener(sessionId, finish);
  }, [sessionId, refresh]);

  function requestConfirmation(repo: string, request: Confirmation) {
    if (
      !alive.current ||
      pendingSessions.has(sessionId) ||
      pendingConfirmation.current
    )
      return;
    const next = { repo, request };
    pendingConfirmation.current = next;
    setConfirmation(next);
  }

  function cancel() {
    pendingConfirmation.current = null;
    setConfirmation(null);
  }

  async function run(operation: () => Promise<string | void>) {
    if (
      !alive.current ||
      pendingSessions.has(sessionId) ||
      pendingConfirmation.current
    )
      return;
    pendingSessions.add(sessionId);
    setBusy(true);
    setNotice(undefined);
    let outcome: Notice | undefined;
    try {
      const result = await operation();
      if (result) outcome = { message: result };
    } catch (error) {
      outcome = { message: String(error), error: true };
    } finally {
      pendingSessions.delete(sessionId);
      completed.dispatchEvent(new CustomEvent(sessionId, { detail: outcome }));
    }
  }

  function execute(target: TargetedConfirmation, account?: number) {
    if (pendingConfirmation.current !== target) return;
    cancel();
    void run(async () => {
      const { result, receipt } = await call(
        "githubExecute",
        sessionId,
        target.repo,
        target.request.action,
        ...(account === undefined ? ([] as const) : ([account] as const)),
        ...(target.request.draftVersion
          ? ([target.request.draftVersion] as const)
          : ([] as const)),
      );
      if (target.request.onSuccess) {
        target.request.onSuccess();
        await window.grove.flushDraftStorage?.();
      }
      await call("githubAcknowledge", sessionId, receipt);
      return result || tr("操作が完了しました。", "Operation completed.");
    });
  }

  return {
    alive,
    busy,
    notice,
    confirmation,
    requestConfirmation,
    cancel,
    execute,
    run,
  };
}
