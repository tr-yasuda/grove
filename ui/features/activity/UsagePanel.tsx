import { call } from "../../shared/bridge.ts";
import { useState } from "react";
import { createPortal } from "react-dom";
import type { Usage } from "../../../src/modules/codex/usage.ts";
import { english, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";

const language = english ? "en-GB" : "ja-JP";
const numbers = new Intl.NumberFormat(language);
const dates = new Intl.DateTimeFormat(language, {
  dateStyle: "medium",
  timeStyle: "short",
});
const unknown = tr("不明", "Unknown");
const title = tr("Codex の利用量", "Codex usage");
const fields = [
  ["totalTokens", tr("合計", "Total")],
  ["inputTokens", tr("入力", "Input")],
  ["cachedInputTokens", tr("キャッシュ済み入力", "Cached input")],
  ["cacheWriteInputTokens", tr("キャッシュ書き込み", "Cache writes")],
  ["outputTokens", tr("出力", "Output")],
  ["reasoningOutputTokens", tr("推論出力", "Reasoning output")],
] as const;
function format(value?: number | null) {
  return typeof value !== "number" ? unknown : numbers.format(value);
}
function Quota({
  name,
  window,
}: {
  name: string;
  window: Usage["quotas"][number]["primary"];
}) {
  if (!window)
    return (
      <p>
        {name} · {unknown}
      </p>
    );
  return (
    <div className="my-2">
      <strong>
        {name} · {window.usedPercent}% {tr("使用", "used")}
      </strong>
      <progress
        aria-label={name}
        value={Math.min(window.usedPercent, 100)}
        max={100}
        className="mx-2 accent-emerald-500"
      />
      <div>
        {typeof window.windowDurationMins === "number" &&
          tr(
            window.windowDurationMins + "分枠 · ",
            window.windowDurationMins + " min window · ",
          )}
        {tr("リセット予定 ", "Resets ")}
        {typeof window.resetsAt !== "number"
          ? unknown
          : dates.format(window.resetsAt * 1000)}
      </div>
      <small>
        {tr("観測日時 ", "Observed ")}
        {dates.format(window.observedAt)}
      </small>
    </div>
  );
}

type HistoryPage = Awaited<ReturnType<typeof call<"usageHistory">>>;
function Samples({
  session,
  choose,
}: {
  session: string;
  choose: (entry: HistoryPage["entries"][number]) => void;
}) {
  const [page, setPage] = useState<HistoryPage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function load(before?: number) {
    setBusy(true);
    setError(false);
    try {
      setPage(await call("usageHistory", session, before));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-3">
      <div className="bar flex-wrap">
        <button type="button" disabled={busy} onClick={() => load()}>
          {tr("利用履歴", "Usage history")}
        </button>
        {page?.next && (
          <button type="button" disabled={busy} onClick={() => load(page.next)}>
            {tr("さらに前の記録", "Older samples")}
          </button>
        )}
      </div>
      {error && (
        <p role="alert">
          {tr(
            "利用履歴を取得できません。再試行してください。",
            "Couldn't load history. Try again.",
          )}
        </p>
      )}
      {page && !page.entries.length && (
        <p>{tr("記録はありません。", "No samples yet.")}</p>
      )}
      <div className="max-h-40 overflow-auto">
        {page?.entries.map((entry) => (
          <button type="button" key={entry.seq} onClick={() => choose(entry)}>
            {dates.format(entry.observed)} · #{entry.seq} ·{" "}
            {entry.method === "thread/tokenUsage/updated"
              ? tr("トークン ", "Tokens ") +
                format(entry.usage?.tokens?.total.totalTokens)
              : tr("アカウントの利用枠", "Account limits")}
          </button>
        ))}
      </div>
    </section>
  );
}
export function UsagePanel({
  session,
  usage,
}: {
  session: string;
  usage?: Usage;
}) {
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState<HistoryPage["entries"][number]>();
  const close = () => {
    setOpen(false);
    setSample(undefined);
  };
  const shown = sample ? sample.usage : usage;
  const tokens = shown?.tokens;
  return (
    <>
      <button
        type="button"
        aria-label={title}
        title={title}
        className="min-w-0 truncate text-xs"
        onClick={() => setOpen(true)}
      >
        {tr("利用量", "Usage")} {format(usage?.tokens?.total.totalTokens)}
      </button>
      {open &&
        createPortal(
          <Modal title={title} close={close}>
            <div className="dialog w-[min(560px,92vw)] text-sm">
              <div className="bar">
                <strong>{title}</strong>
                <div className="push" />
                <button type="button" onClick={close}>
                  {tr("閉じる", "Close")}
                </button>
              </div>
              {sample ? (
                <div className="bar">
                  <strong>
                    #{sample.seq} · {dates.format(sample.observed)}
                  </strong>
                  <button type="button" onClick={() => setSample(undefined)}>
                    {tr("最新に戻る", "Back to latest")}
                  </button>
                </div>
              ) : (
                <p>
                  {tr(
                    "直近の Codex 実行で観測した値です。通知のない項目は不明です。",
                    "Updates from the latest Codex run. Missing values are unknown.",
                  )}
                </p>
              )}
              <strong>{tr("トークン数", "Tokens")}</strong>
              {tokens && <small> · {dates.format(tokens.observedAt)}</small>}
              <table className="my-2 w-full text-right tabular-nums">
                <thead>
                  <tr>
                    <th>{tr("項目", "Metric")}</th>
                    <th>{tr("スレッド累計", "Thread total")}</th>
                    <th>{tr("直近", "Last")}</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map(([key, label]) => (
                    <tr key={key}>
                      <th className="text-left">{label}</th>
                      <td>{format(tokens?.total[key])}</td>
                      <td>{format(tokens?.last[key])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                {tr("コンテキスト上限 ", "Context window ")}
                {format(tokens?.modelContextWindow)}
              </p>
              <strong>{tr("アカウントの利用枠", "Account limits")}</strong>
              {shown?.quotas.length ? (
                shown.quotas.map((quota) => (
                  <section key={quota.id}>
                    <div className="mt-2 wrap-anywhere">{quota.id}</div>
                    <Quota
                      name={tr("主枠", "Primary")}
                      window={quota.primary}
                    />
                    <Quota
                      name={tr("副枠", "Secondary")}
                      window={quota.secondary}
                    />
                  </section>
                ))
              ) : (
                <p>{unknown}</p>
              )}
              <Samples session={session} choose={setSample} />
            </div>
          </Modal>,
          document.body,
        )}
    </>
  );
}
