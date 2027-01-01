import { useEffect, useState } from "react";
import { tr } from "../../shared/ja.ts";
import ThreeTextWorker from "./threeTextDiff.worker.ts?worker";
import type { ThreeTextDiff } from "./threeTextDiff.ts";
import { ThreeTextChanges } from "./ThreeTextChanges.tsx";
import { editorError } from "./editorStyles.ts";

type Triple = readonly [string, string, string];
const orders = [
  [0, 1, 2],
  [1, 0, 2],
  [2, 0, 1],
] as const;
// 2件の差分と同じ待ち時間を上限に、応答しない Worker を終了する。
const comparisonDeadlineMs = 10_000;

export function ThreeTextComparison({
  texts,
  labels,
}: {
  texts: Triple;
  labels: Triple;
}) {
  const [base, setBase] = useState(0);
  const [a, b, c] = orders[base];
  return (
    <>
      <label className="flex min-w-0 items-center gap-2 text-sm">
        {tr("基準にする入力", "Compare against")}
        <select
          className="min-w-0 max-w-full rounded border border-grove-line bg-grove-dark p-1"
          value={base}
          onChange={(event) => setBase(event.currentTarget.selectedIndex)}
        >
          {labels.map((label, index) => (
            <option key={index} value={index}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <Comparison
        key={base}
        texts={[texts[a], texts[b], texts[c]]}
        labels={[labels[a], labels[b], labels[c]]}
      />
    </>
  );
}

function Comparison({
  texts: [base, first, second],
  labels,
}: {
  texts: Triple;
  labels: Triple;
}) {
  const [result, setResult] = useState<ThreeTextDiff | "limit" | "failed">();
  useEffect(() => {
    let worker: Worker | undefined;
    let closed = false;
    const timer = setTimeout(() => finish("failed"), comparisonDeadlineMs);
    function stop() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      worker?.terminate();
    }
    function finish(value: ThreeTextDiff | "limit" | "failed") {
      if (closed) return;
      stop();
      setResult(value);
    }
    try {
      worker = new ThreeTextWorker();
      worker.onmessage = ({ data }: MessageEvent<ThreeTextDiff | "limit">) =>
        finish(data);
      worker.onerror = (event) => {
        event.preventDefault();
        finish("failed");
      };
      worker.onmessageerror = () => finish("failed");
      worker.postMessage([base, first, second]);
    } catch {
      finish("failed");
    }
    return stop;
  }, [base, first, second]);
  if (!result)
    return <output>{tr("3件を比較中…", "Comparing three texts…")}</output>;
  if (result === "limit" || result === "failed")
    return (
      <p className={editorError} role="alert">
        {result === "limit"
          ? tr(
              "比較できる行数か変更量を超えました。入力に戻り、範囲を短くしてください。",
              "Too many lines or changes. Return to the inputs and compare a smaller section.",
            )
          : tr(
              "3件の比較を完了できませんでした。入力に戻って再試行してください。",
              "Could not finish comparing the three texts. Return to the inputs and try again.",
            )}
      </p>
    );
  return <ThreeTextChanges labels={labels} result={result} />;
}
