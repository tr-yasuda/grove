import { useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

export function OutcomeRecovery({ sessionId }: { sessionId: string }) {
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function retry() {
    if (saving.current) return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      await call("retryOutcome", sessionId);
    } catch (failure) {
      saving.current = false;
      setPending(false);
      setError(String(failure));
    }
  }
  return (
    <div className="ask" role="alert">
      {tr(
        "実行は終了しましたが、結果またはチェックポイントを保存できませんでした。空き容量や権限を確認して、閉じる前に保存を再試行してください。依頼は再送されません。",
        "The run ended, but its result or checkpoint couldn't be saved. Check disk space and permissions, then retry saving before closing. This won't resend your request.",
      )}
      {error && <div className="wrap-anywhere">{error}</div>}
      <button type="button" disabled={pending} onClick={() => void retry()}>
        {pending
          ? tr("保存中…", "Saving…")
          : tr("保存を再試行", "Retry saving")}
      </button>
    </div>
  );
}
