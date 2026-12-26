import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Change } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import {
  readReview,
  readReviewPoint,
  writeReview,
  subscribeReviewPoints,
} from "../../shared/reviewStorage.ts";
import {
  isSinceReview,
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
  pinnedTarget?: boolean;
  from: (revision: string) => void;
};

type Props = ReviewScope & {
  changes: Change[];
  unavailableCount: number;
  current?: string;
  children: (changes: Change[], viewed: Viewed) => ReactNode;
};

// Remount on session or base changes. A new target keeps unchanged file marks.
export function ReviewProgress({
  session,
  base,
  defaultBase,
  target,
  pinnedTarget = false,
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
    readReviewPoint(session),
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
  const sinceReview = isSinceReview(base, baseline, pinnedTarget);
  const allChanges = base === defaultBase && !pinnedTarget;
  function toggle() {
    if (!selected?.version) return;
    const next = toggleViewed(viewed, selected);
    setTemporary(!writeReview(storageKey, Array.from(next)));
    setViewed(next);
  }
  function finish() {
    if (unavailableCount) return;
    if (!writeReview(baselineKey, target)) {
      setFailedPoint(target);
      return;
    }
    setFailedPoint(undefined);
    void window.grove?.flushDraftStorage?.().catch(() => {
      window.alert(
        tr(
          "レビュー済みの版をディスクに保存できたか確認できません。再起動後に比較元を確認してください。",
          "Could not confirm that the reviewed version was saved to disk. Check the comparison base after restarting.",
        ),
      );
    });
    if (sinceReview) from(target);
  }
  return (
    <>
      {(target || baseline || !allChanges) && (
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
          {!unavailableCount && target && target !== baseline && (
            <button type="button" onClick={finish}>
              {tr(
                "この版をレビュー済みにする",
                "Mark this version as reviewed",
              )}
            </button>
          )}
          <button
            type="button"
            aria-pressed={allChanges}
            className={allChanges ? "selected" : ""}
            onClick={() => {
              setPendingOnly(false);
              from("");
            }}
          >
            {tr("すべての変更", "All changes")}
          </button>
          {baseline && (
            <button
              type="button"
              title={baseline}
              aria-pressed={sinceReview}
              className={sinceReview ? "selected" : ""}
              onClick={() => {
                setPendingOnly(false);
                from(baseline);
              }}
            >
              {tr("前回レビュー以降", "Since last review")}
            </button>
          )}
        </div>
      )}
      {failedPoint === target && (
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
