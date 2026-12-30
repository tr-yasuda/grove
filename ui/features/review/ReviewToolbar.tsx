import { useState } from "react";
import { ImpactPanel } from "./ImpactPanel.tsx";
import { PartialChanges } from "./PartialChanges.tsx";
import { WorkingConflicts } from "./WorkingConflicts.tsx";
import { GitStash } from "./GitStash.tsx";
import { FlywayReview } from "./FlywayReview.tsx";
import {
  LiquibaseReview,
  type OpenLiquibaseLocation,
} from "./LiquibaseReview.tsx";
import { SpringModulithReview } from "./SpringModulithReview.tsx";
import { KustomizeReview } from "./KustomizeReview.tsx";
import { StagedReview } from "./StagedReview.tsx";
import {
  emptyStagedCommitDraft,
  type StagedCommitDraft,
} from "./StagedCommitDialog.tsx";
import type { Point } from "../../../src/store.ts";
import { nearbyFiles } from "../settings/keyboard.ts";
import { clock } from "../../shared/common.tsx";
import {
  ChevronRight,
  Columns2,
  FileCode2,
  GitCommitHorizontal,
  Problem,
  Rows2,
  SquareStack,
} from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";

const SHORT_REVISION_LENGTH = 7;
type Props = {
  children?: React.ReactNode;
  editing: boolean;
  session?: string;
  partial?: { session: string; refresh: () => void };
  conflictResolution?: {
    session: string;
    cwd: string;
    canStage: (path: string) => boolean;
    refresh: () => void;
  };
  current?: string;
  sessionName?: string;
  base?: string;
  worktree?: string;
  stagedChangesDiffer?: boolean;
  refreshAfterCommit?: () => void;
  split: boolean;
  divide: (split: boolean) => void;
  old: string;
  target: string;
  from: (revision: string) => void;
  to: (revision: string) => void;
  tip?: { hash: string; name: string };
  points: Point[];
  open: (file: string) => void;
  browseNearby?: () => void;
  openLiquibaseLocation?: OpenLiquibaseLocation;
};
export function ReviewToolbar({
  children,
  editing,
  session,
  partial,
  conflictResolution,
  current,
  sessionName,
  base,
  worktree,
  stagedChangesDiffer,
  refreshAfterCommit,
  split,
  divide,
  old,
  target,
  from,
  to,
  tip,
  points,
  open,
  browseNearby,
  openLiquibaseLocation,
}: Props) {
  const [commitDrafts, setCommitDrafts] = useState(
    new Map<string, StagedCommitDraft>(),
  );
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
      {p.rev.slice(0, SHORT_REVISION_LENGTH)} · {ja(p.label)} {clock(p.time)}
    </option>
  ));
  return (
    <>
      <div className="tabs">
        <SquareStack />
        <span className="shrink-0 whitespace-nowrap">
          {editing ? tr("エディター", "Editor") : tr("レビュー", "Review")}
        </span>
        <ChevronRight />
        {editing && current && browseNearby ? (
          <button
            type="button"
            className="max-w-1/3 min-w-0 shrink-0"
            title={`${ja(nearbyFiles)} · ${current}`}
            aria-label={`${ja(nearbyFiles)} · ${current}`}
            aria-haspopup="dialog"
            onClick={browseNearby}
          >
            <span className="ellipsis">{current}</span>
          </button>
        ) : (
          <span
            className="ellipsis max-w-1/3 shrink-0"
            title={
              current ? tr("ファイル", "File") + " · " + current : sessionName
            }
          >
            {current || sessionName}
          </span>
        )}
        <div className="push" />
        {children}
        {!editing && session && (
          <StagedReview
            key={`staged:${session}`}
            session={session}
            draft={commitDrafts.get(session) ?? emptyStagedCommitDraft}
            saveDraft={(draft) =>
              setCommitDrafts((previous) => {
                const next = new Map(previous);
                if (draft === emptyStagedCommitDraft) next.delete(session);
                else next.set(session, draft);
                return next;
              })
            }
            refreshWorkspace={refreshAfterCommit}
          />
        )}
        {session && <GitStash key={`stash:${session}`} session={session} />}
        {conflictResolution && (
          <WorkingConflicts
            key={`conflicts:${conflictResolution.session}`}
            {...conflictResolution}
            current={current}
            open={open}
          />
        )}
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
          {session && fromRevision && !target && (
            <KustomizeReview
              key={JSON.stringify([session, fromRevision])}
              session={session}
              base={fromRevision}
              current={current}
            />
          )}
          {session && fromRevision && !target && (
            <FlywayReview
              key={JSON.stringify(["flyway", session, fromRevision])}
              session={session}
              base={fromRevision}
            />
          )}
          {session && fromRevision && !target && openLiquibaseLocation && (
            <LiquibaseReview
              key={JSON.stringify(["liquibase", session, fromRevision])}
              session={session}
              base={fromRevision}
              current={current}
              openLocation={openLiquibaseLocation}
            />
          )}
          {session && fromRevision && toRevision && (
            <SpringModulithReview
              key={session}
              session={session}
              base={fromRevision}
              target={toRevision}
              worktree={!target}
            />
          )}
          <div className="bar revision-range">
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
                  {tip.hash.slice(0, SHORT_REVISION_LENGTH)} · {tip.name}
                </option>
              )}
              {old !== tip?.hash && pinnedRevision(old)}
              {checkpoints}
            </select>
            <span aria-hidden="true">→</span>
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
        </div>
      )}
      {!editing && !target && stagedChangesDiffer && (
        <output className="flex shrink-0 items-start gap-2 border-b border-grove-line px-3 py-2 text-amber-200">
          <Problem aria-hidden="true" />
          <span className="min-w-0 wrap-anywhere">
            {tr(
              "ステージ済みの内容が作業ツリーと異なります。コミット前に「ステージ済みの差分」を開いて確認してください。",
              "Staged changes differ from the worktree. Open Staged changes to check them before committing.",
            )}
          </span>
        </output>
      )}
    </>
  );
}
