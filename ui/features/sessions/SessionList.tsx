import type { GitHubLink } from "../../../src/modules/github/links.ts";

import { WorktreeManager } from "./WorktreeManager.tsx";
import { sessionRows } from "./inbox.ts";
import { sessionContexts } from "./sessionContext.ts";
import { useMemo, useLayoutEffect, useRef, useState } from "react";
import type { Session } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { short } from "../../shared/common.tsx";
import { Archive, Pencil, Plus } from "../../shared/icons.ts";
import { ja, tr } from "../../shared/ja.ts";

type Props = {
  sessions: (Session & { github?: GitHubLink })[];
  id: string;
  archive: boolean;
  inbox: boolean;
  setInbox: (value: boolean) => void;
  showArchive: (archived: boolean) => void;
  navigate: (id: string) => void;
  create: () => void;
  rename: (name: string) => void;
};
export function SessionList({
  sessions,
  id,
  archive,
  inbox,
  setInbox,
  showArchive,
  navigate,
  create,
  rename,
}: Props) {
  const { attention, visibleSessions } = sessionRows(sessions, archive, inbox);
  const [pendingArchives, setPendingArchives] = useState<string[]>([]);
  const [archiveError, setArchiveError] = useState<{
    id: string;
    message: string;
  }>();
  // Even a round trip to another session or list invalidates an old
  // navigation intent. The write itself remains pending for that session.
  const selection = useRef<{ id: string; archive: boolean } | null>(null);
  useLayoutEffect(() => {
    selection.current = { id, archive };
    return () => {
      selection.current = null;
    };
  }, [id, archive, inbox]);
  async function changeArchive(target: boolean) {
    const origin = selection.current;
    if (!origin || pendingArchives.includes(id)) return;
    setArchiveError(undefined);
    setPendingArchives((pending) => [...pending, id]);
    try {
      await call("archive", id, target);
      if (selection.current === origin) {
        setInbox(false);
        showArchive(target);
      }
    } catch (error) {
      if (selection.current === origin)
        setArchiveError({ id, message: String(error) });
    } finally {
      setPendingArchives((pending) =>
        pending.filter((sessionId) => sessionId !== id),
      );
    }
  }
  const contexts = useMemo(() => sessionContexts(sessions), [sessions]);
  const selectedSession = visibleSessions.find((session) => session.id === id);
  const active =
    selectedSession?.state === "running" ||
    selectedSession?.state === "waiting";
  return (
    <>
      <div className="bar caption session-heading">
        <span className="ellipsis">
          {archive ? tr("アーカイブ", "Archive") : tr("セッション", "Sessions")}
        </span>
        <div className="push" />
        <WorktreeManager
          sessions={sessions}
          navigate={(next) => {
            setInbox(false);
            navigate(next);
          }}
        />
        {!archive && (
          <button
            type="button"
            aria-pressed={inbox}
            className={inbox ? "selected" : ""}
            title={tr(
              "承認・質問待ち、失敗、中断を表示（検索で @inbox）",
              "Waiting, failed and interrupted sessions (@inbox)",
            )}
            onClick={() => setInbox(!inbox)}
          >
            {tr("要対応", "Inbox")} {attention.length}
          </button>
        )}
        <button
          type="button"
          title={
            archive
              ? tr("セッションに戻る", "Show sessions")
              : tr("アーカイブを表示", "Show archive")
          }
          onClick={() => {
            setInbox(false);
            showArchive(!archive);
          }}
        >
          <Archive />
        </button>
        <button type="button" title={ja("New session")} onClick={create}>
          <Plus />
        </button>
      </div>
      <section
        className="sessions h-[37%] px-[6px]"
        aria-label={tr("セッション一覧", "Session list")}
      >
        {!archive && inbox && !attention.length && (
          <output className="p-2 text-xs">
            {tr("要対応のセッションはありません", "Nothing needs attention")}
          </output>
        )}
        {visibleSessions.map((session) => (
          <button
            type="button"
            key={session.id}
            className={session.id === id ? "selected" : ""}
            onClick={() => navigate(session.id)}
            title={session.cwd}
            aria-current={session.id === id ? "true" : undefined}
          >
            <i className={session.state} />
            <span className="ellipsis">
              {session.name}
              <small>
                {session.provider === "claude" ? "Claude Code · " : "Codex · "}
                {contexts.get(session.id) ?? short(session.repo)} ·{" "}
                {ja(session.state)}
              </small>
              {session.github && (
                <small
                  className="whitespace-normal break-words"
                  title={tr(
                    "最後に取得した GitHub の状態",
                    "Last fetched GitHub status",
                  )}
                >
                  #{session.github.number} · head CI {session.github.ci} ·{" "}
                  {tr("未解決", "Unresolved")}{" "}
                  {session.github.unresolved ?? "—"}
                </small>
              )}
            </span>
          </button>
        ))}
      </section>
      {selectedSession && (
        <div className="bar manage">
          <button
            type="button"
            onClick={() => {
              rename(selectedSession.name);
            }}
          >
            <Pencil />
            {tr("名前を変更", "Rename")}
          </button>
          <button
            type="button"
            disabled={active || pendingArchives.includes(id)}
            onClick={() => changeArchive(!selectedSession.archived)}
          >
            <Archive />
            {selectedSession.archived
              ? tr("復元", "Restore")
              : tr("アーカイブ", "Archive")}
          </button>
        </div>
      )}
      {archiveError?.id === id && (
        <div
          role="alert"
          className="max-h-20 overflow-auto wrap-anywhere px-2 text-xs text-[#f4d5a1]"
        >
          {archiveError.message}
        </div>
      )}
    </>
  );
}
