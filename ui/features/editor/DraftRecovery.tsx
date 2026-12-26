import { type Ref, useState } from "react";
import type { Draft } from "./drafts.ts";
import { tr } from "../../shared/ja.ts";
export function DraftRecovery({
  backup,
  after,
  summaryRef,
  onRestore,
  onDiscard,
}: {
  summaryRef?: Ref<HTMLElement>;
  backup: Draft;
  after: string;
  onRestore: () => void;
  onDiscard: () => Promise<void>;
}) {
  const canRestore = backup.base === after || backup.pendingBase === after;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="recovery max-h-[35%] overflow-auto border-0 border-b border-solid border-[#615132] px-[12px] py-[7px] text-[12px] text-[#f4d5a1]">
      {canRestore
        ? tr("未保存の下書きがあります。", "Unsaved draft available.")
        : tr(
            "ディスクの内容が変わりました。下書きをコピーしてから現在の内容と照合してください。",
            "The file changed on disk. Copy the draft before reconciling.",
          )}
      <details>
        <summary ref={summaryRef}>{tr("下書きの内容", "Draft text")}</summary>
        <textarea
          className="h-[100px] w-full"
          aria-label={tr("下書きの内容", "Draft text")}
          readOnly
          value={backup.text}
        />
      </details>
      {canRestore && (
        <button
          className="ml-[4px] inline-flex"
          type="button"
          disabled={pending}
          onClick={onRestore}
        >
          {tr("下書きを復元", "Restore draft")}
        </button>
      )}
      <button
        className="ml-[4px] inline-flex"
        type="button"
        disabled={pending}
        onClick={async () => {
          if (!confirm(tr("下書きを破棄しますか？", "Discard saved draft?")))
            return;
          setPending(true);
          try {
            await onDiscard();
          } catch (err) {
            setError(String(err));
          } finally {
            setPending(false);
          }
        }}
      >
        {tr("下書きを破棄", "Discard draft")}
      </button>
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
