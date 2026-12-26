import { ImpactPanel } from "./ImpactPanel.tsx";
import { PartialChanges } from "./PartialChanges.tsx";
import type { Point } from "../../../src/store.ts";
import { clock } from "../../shared/common.tsx";
import {
  ChevronRight,
  Columns2,
  FileCode2,
  GitCommitHorizontal,
  Rows2,
  SquareStack,
} from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";

const SHORT_REVISION_LENGTH = 7;
type Props = {
  editing: boolean;
  session?: string;
  partial?: { session: string; refresh: () => void };
  current?: string;
  sessionName?: string;
  base?: string;
  worktree?: string;
  split: boolean;
  divide: (split: boolean) => void;
  old: string;
  target: string;
  from: (revision: string) => void;
  to: (revision: string) => void;
  tip?: { hash: string; name: string };
  points: Point[];
  open: (file: string) => void;
};
export function ReviewToolbar({
  editing,
  session,
  partial,
  current,
  sessionName,
  base,
  worktree,
  split,
  divide,
  old,
  target,
  from,
  to,
  tip,
  points,
  open,
}: Props) {
  const fromRevision = old || base,
    toRevision = target || worktree;
  // A note may reference a branch tip from an earlier app run.
  function pinnedRevision(revision: string) {
    if (!revision || points.some((point) => point.rev === revision))
      return null;
    return (
      <option value={revision}>
        {tr("固定", "Pinned")} · {revision.slice(0, SHORT_REVISION_LENGTH)}
      </option>
    );
  }
  const checkpoints = points.map((p) => (
    <option key={p.rev + p.label + p.time} value={p.rev}>
      {ja(p.label)} {clock(p.time)} · {p.rev.slice(0, SHORT_REVISION_LENGTH)}
    </option>
  ));
  return (
    <>
      <div className="tabs">
        <SquareStack />
        {editing ? tr("エディター", "Editor") : tr("レビュー", "Review")}
        <ChevronRight />
        <span className="ellipsis">{current || sessionName}</span>
        <div className="push" />
        {!editing && (
          <>
            {session && fromRevision && toRevision && current && (
              <ImpactPanel
                key={JSON.stringify([session, fromRevision, toRevision])}
                session={session}
                base={fromRevision}
                target={toRevision}
              />
            )}
            {partial && worktree && !target && (
              <PartialChanges
                key={JSON.stringify([partial.session, current, worktree])}
                {...partial}
                target={worktree}
                path={current}
              />
            )}
            <button
              type="button"
              title={tr("左右に並べる", "Side by side")}
              className={split ? "selected" : ""}
              onClick={() => divide(true)}
            >
              <Columns2 />
            </button>
            <button
              type="button"
              title={tr("統合表示", "Unified")}
              className={!split ? "selected" : ""}
              onClick={() => divide(false)}
            >
              <Rows2 />
            </button>
          </>
        )}
      </div>
      {!editing && (
        <div className="bar revisions">
          <GitCommitHorizontal />
          <select
            aria-label={tr("比較元", "From")}
            value={old}
            onChange={(e) => from(e.target.value)}
          >
            <option value="">
              {tr("基準", "Base")} · {base?.slice(0, SHORT_REVISION_LENGTH)}
            </option>
            {tip && (
              <option value={tip.hash}>
                {tip.name} · {tip.hash.slice(0, SHORT_REVISION_LENGTH)}
              </option>
            )}
            {old !== tip?.hash && pinnedRevision(old)}
            {checkpoints}
          </select>
          →
          <select
            aria-label={tr("比較先", "To")}
            value={target}
            onChange={(e) => to(e.target.value)}
          >
            <option value="">
              {tr("作業ツリー", "Worktree")} ·{" "}
              {worktree?.slice(0, SHORT_REVISION_LENGTH)}
            </option>
            {pinnedRevision(target)}
            {checkpoints}
          </select>
          {current && (
            <button
              type="button"
              title={tr("エディターで開く", "Open in editor")}
              onClick={() => open(current)}
            >
              <FileCode2 />
            </button>
          )}
        </div>
      )}
    </>
  );
}
