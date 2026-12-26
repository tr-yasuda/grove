import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Change } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import {
  readReview,
  writeReview,
  subscribeReviewPoints,
} from "../../shared/reviewStorage.ts";
import {
  restoreViewed,
  reviewState,
  toggleViewed,
  type Viewed,
} from "./progress.ts";

export type ReviewScope = {
  session: string;
  base: string;
  defaultBase: string;
  target: string;
  from: (revision: string) => void;
};

type Props = ReviewScope & {
  changes: Change[];
  unavailableCount: number;
  current?: string;
  children: (changes: Change[], viewed: Viewed) => ReactNode;
};

function readBaseline(key: string) {
  const value = readReview(key);
  return typeof value === "string" &&
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
    ? value
    : "";
}

// Remount on session or base changes. A new target keeps unchanged file marks.
export function ReviewProgress({
  session,
  base,
  defaultBase,
  target,
  from,
  changes,
  unavailableCount,
  current,
  children,
}: Props) {
  const storageKey = "grove.viewed." + JSON.stringify([session, base]);
  const baselineKey = "grove.lastReview." + session;
  const [viewed, setViewed] = useState(() =>
    restoreViewed(readReview(storageKey)),
  );
  const baseline = useSyncExternalStore(subscribeReviewPoints, () =>
    readBaseline(baselineKey),
  );
  const [temporary, setTemporary] = useState(false);
  const [failedPoint, setFailedPoint] = useState<string>();
  const [pendingOnly, setPendingOnly] = useState(false);
  const pending = useMemo(
    () => changes.filter((change) => reviewState(viewed, change) !== "viewed"),
    [changes, viewed],
  );
  const selected = changes.find((change) => change.path === current);
  const checked = !!selected && reviewState(viewed, selected) === "viewed";
  const total = changes.length + unavailableCount;
  const viewedCount = changes.length - pending.length;
  const complete = total > 0 && viewedCount === total;
  function toggle() {
    if (!selected?.version) return;
    const next = toggleViewed(viewed, selected);
    setTemporary(!writeReview(storageKey, Array.from(next)));
    setViewed(next);
  }
  function finish() {
    if (!complete) return;
    if (writeReview(baselineKey, target)) {
      setFailedPoint(undefined);
    } else setFailedPoint(target);
  }
  return (
    <>
      {(total > 0 || baseline) && (
        <div className="flex flex-wrap items-center gap-1 px-2 py-1 text-xs">
          {total > 0 && (
            <>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  disabled={!selected?.version}
                  checked={checked}
                  onChange={toggle}
                />
                {tr("確認済み", "Viewed")} {viewedCount}/{total}
              </label>
              <button
                type="button"
                aria-pressed={pendingOnly}
                className={pendingOnly ? "selected" : ""}
                onClick={() => setPendingOnly(!pendingOnly)}
              >
                {tr("未確認のみ", "Unreviewed only")}
              </button>
            </>
          )}
          {complete && target && target !== baseline && (
            <button type="button" onClick={finish}>
              {tr("レビュー完了を記録", "Save review point")}
            </button>
          )}
          {base !== defaultBase && (
            <button type="button" onClick={() => from("")}>
              {tr("基準に戻す", "Use base")}
            </button>
          )}
          {baseline && baseline !== target && base !== baseline && (
            <button
              type="button"
              title={baseline}
              onClick={() => from(baseline)}
            >
              {tr("前回レビューから", "Since last review")}
            </button>
          )}
        </div>
      )}
      {complete && failedPoint === target && (
        <output className="hint">
          {tr(
            "レビュー完了を記録できません。再試行してください。",
            "Couldn’t save the review point. Try again.",
          )}
        </output>
      )}
      {temporary && (
        <output className="hint">
          {tr(
            "確認状況を保存できません。この画面を離れると失われます。",
            "Review progress couldn’t be saved. It will be lost when you leave this view.",
          )}
        </output>
      )}
      {pendingOnly && complete && (
        <output className="hint">
          {tr("すべて確認済み", "All files viewed")}
        </output>
      )}
      {children(pendingOnly ? pending : changes, viewed)}
    </>
  );
}
