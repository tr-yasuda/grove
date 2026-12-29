import { useEffect, useState } from "react";
import type { ForkOrigin } from "../../../src/modules/provisioning/fork.ts";
import type { Entry } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { ActivityLog } from "../activity/ActivityLog.tsx";

const PAGE_SIZE = 150;
const SHORT_REVISION_LENGTH = 10;
function HistoryPage({
  id,
  agent,
  cursor,
  page,
}: {
  id: string;
  agent: string;
  cursor: number;
  page: (cursor: number) => void;
}) {
  const [events, setEvents] = useState<Entry[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void call("forkHistory", id, cursor)
      .then((rows) => {
        if (active) setEvents(rows);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [id, cursor]);
  if (failed)
    return (
      <div role="alert">
        {tr(
          "元の履歴を開けません。閉じて再試行してください。",
          "Couldn't load history. Close and try again.",
        )}
      </div>
    );
  if (!events) return <output>{tr("読み込み中…", "Loading…")}</output>;
  if (!events.length)
    return <p>{tr("元の履歴はありません。", "No earlier activity.")}</p>;
  return (
    <>
      {events.length === PAGE_SIZE && events[0].seq > 1 && (
        <button type="button" onClick={() => page(events[0].seq - 1)}>
          {tr("分岐元の以前の履歴", "Older source activity")}
        </button>
      )}
      <ActivityLog
        agent={agent}
        events={events}
        filter="Activity"
        sourceHistory
      />
    </>
  );
}
export function ForkHistory({
  id,
  agent,
  origin,
}: {
  id: string;
  agent: string;
  origin: ForkOrigin;
}) {
  const [open, setOpen] = useState(false);
  const [cursor, page] = useState(origin.until);
  return (
    <section className="border-b border-grove-line">
      <button
        className="max-w-full text-left wrap-anywhere whitespace-normal"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {tr("分岐元の履歴（閲覧専用）", "Source history (read-only)")} ·{" "}
        {origin.name} · {origin.tree.slice(0, SHORT_REVISION_LENGTH)}
      </button>
      {open && (
        <div className="max-h-64 overflow-auto border-l border-emerald-800 pl-2">
          {cursor !== origin.until && (
            <button type="button" onClick={() => page(origin.until)}>
              {tr("分岐時点に戻る", "Back to the fork")}
            </button>
          )}
          <HistoryPage
            agent={agent}
            key={cursor}
            id={id}
            cursor={cursor}
            page={page}
          />
        </div>
      )}
    </section>
  );
}
