import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";

export function usePendingSessions(reportError: (message: string) => void) {
  const [pending, setPending] = useState<
    Awaited<ReturnType<typeof call<"pendingSessions">>>
  >([]);
  const latestRequest = useRef<symbol | null>(null);
  const refresh = useCallback(() => {
    const request = Symbol("pending sessions");
    latestRequest.current = request;
    void call("pendingSessions")
      .then((rows) => {
        if (latestRequest.current === request) setPending(rows);
      })
      .catch((error) => {
        if (latestRequest.current === request) reportError(String(error));
      });
  }, [reportError]);
  useEffect(() => {
    refresh();
    return () => {
      // Invalidate even a manual refresh started after the effect ran.
      latestRequest.current = null;
    };
  }, [refresh]);
  return { pending, refresh };
}
export function SessionRecovery({
  registration,
  created,
}: {
  registration: ReturnType<typeof usePendingSessions>;
  created: (id: string) => void;
}) {
  const active = useDialogLifetime();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!registration.pending.length) return null;
  async function handle(id: string, forget: boolean) {
    if (busy) return;
    if (
      forget &&
      !confirm(
        tr(
          "一覧から復旧記録を外します。作業ツリーとブランチは残ります。続けますか？",
          "Forget the recovery record? Your worktree and branch will stay on disk.",
        ),
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      if (forget) await call("forgetPendingSession", id);
      else {
        const recovered = await call("recoverSession", id);
        if (active.current) created(recovered.id);
      }
    } catch (error) {
      if (active.current) setError(String(error));
    } finally {
      registration.refresh();
      if (active.current) setBusy(false);
    }
  }
  return (
    <section
      aria-label={tr("作成が中断されたセッション", "Interrupted session setup")}
    >
      <h4>{tr("作成が中断されたセッション", "Interrupted session setup")}</h4>
      {registration.pending.map((session) => (
        <div key={session.id} className="mb-[8px]">
          <strong>{session.name}</strong>
          <div className="wrap-anywhere">{session.cwd}</div>
          <div className="bar">
            <button
              type="button"
              disabled={busy}
              onClick={() => handle(session.id, false)}
            >
              {tr("作業ツリーから復旧", "Recover worktree")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handle(session.id, true)}
            >
              {tr("記録のみ削除", "Forget record")}
            </button>
          </div>
        </div>
      ))}
      {error && (
        <div role="alert" className="wrap-anywhere">
          {error}
        </div>
      )}
    </section>
  );
}
