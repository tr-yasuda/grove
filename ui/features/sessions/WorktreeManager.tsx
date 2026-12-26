import { CandidatePanel } from "./CandidatePanel.tsx";
import { ConflictPreview } from "./ConflictPreview.tsx";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Session } from "../../../src/store.ts";
import { call } from "../../shared/bridge.ts";
import { Folder, RefreshCw } from "../../shared/icons.ts";
import { english, ja, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { beginScan, finishScan, type Usage } from "./worktreeScan.ts";

type Props = { sessions: Session[]; navigate: (id: string) => void };
const title = tr("作業ツリーの管理", "Manage worktrees");
const date = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
});
// Limit disk contention when a profile has many archived worktrees.
const PARALLEL_SCANS = 2;

function size(kib: number) {
  if (kib < 1024) return kib + " KiB";
  return kib >= 1024 ** 2
    ? (kib / 1024 ** 2).toFixed(2) + " GiB"
    : (kib / 1024).toFixed(1) + " MiB";
}

function details(usage: Usage | null | undefined) {
  if (usage === undefined) return tr("確認中…", "Checking…");
  if (usage === null)
    return tr(
      "所有情報または Git の状態を確認できません。作業先を確認して再計測してください。",
      "Can't verify ownership or Git status. Check the path and refresh.",
    );
  return [
    usage.branch || "detached HEAD",
    usage.dirty && tr("追跡ファイルに変更あり", "Tracked changes"),
    usage.untracked && tr("未追跡あり", "Untracked files"),
    usage.ignored && tr("無視ファイルあり", "Ignored files"),
    !usage.dirty && !usage.untracked && tr("変更なし", "Clean"),
    tr(
      "元の HEAD にないコミット " + usage.ahead,
      "Commits outside source HEAD: " + usage.ahead,
    ),
    usage.lastActivity !== null &&
      tr("最終記録 ", "Last record ") + date.format(usage.lastActivity),
  ]
    .filter(Boolean)
    .join(" · ");
}

function Inventory({
  sessions,
  navigate,
  close,
}: Props & { close: () => void }) {
  const [scan, setScan] = useState(() =>
    beginScan(
      0,
      sessions.map((session) => session.id),
    ),
  );
  const [largestFirst, setLargestFirst] = useState(false);
  const [archivedOnly, setArchivedOnly] = useState(false);
  const { generation, results } = scan;
  // Snapshot the ids only on opening or explicit refresh. Streaming events
  // update the live session labels without restarting the disk traversal.
  const ids = scan.ids;
  useEffect(() => {
    let closed = false;
    const queue = ids.values();
    async function measure() {
      while (!closed) {
        const id = queue.next().value;
        if (!id) return;
        const usage = await call("worktreeUsage", id).catch(() => null);
        if (!closed)
          setScan((current) => finishScan(current, generation, id, usage));
      }
    }
    for (let slot = 0; slot < PARALLEL_SCANS; slot++) void measure();
    return () => {
      closed = true;
    };
  }, [ids, generation]);

  const visible = sessions.filter(
    (session) => !archivedOnly || session.archived,
  );
  const rows = [...visible];
  if (largestFirst)
    rows.sort(
      (a, b) =>
        (results.get(b.id)?.usageKiB ?? -1) -
        (results.get(a.id)?.usageKiB ?? -1),
    );
  const measured = rows.flatMap(
    (session) => results.get(session.id)?.usageKiB ?? [],
  );
  return (
    <div className="dialog w-[min(760px,92vw)] text-sm font-normal tracking-normal normal-case">
      <div className="bar flex-wrap">
        <strong>{title}</strong>
        <div className="push" />
        <button
          type="button"
          onClick={() =>
            setScan(
              beginScan(
                generation + 1,
                sessions.map((session) => session.id),
              ),
            )
          }
        >
          <RefreshCw />
          {tr("再計測", "Refresh")}
        </button>
        <button type="button" onClick={close}>
          {tr("閉じる", "Close")}
        </button>
      </div>
      <p>
        {tr(
          "アーカイブや復元は各セッションを開いて操作できます。アーカイブしても容量は減りません。",
          "Open a session to archive or restore it. Archiving keeps all files.",
        )}
      </p>
      <div className="bar flex-wrap">
        <button
          type="button"
          aria-pressed={archivedOnly}
          className={archivedOnly ? "selected" : ""}
          onClick={() => setArchivedOnly(!archivedOnly)}
        >
          {tr("アーカイブのみ", "Archived only")}
        </button>
        <button
          type="button"
          aria-pressed={largestFirst}
          className={largestFirst ? "selected" : ""}
          onClick={() => setLargestFirst(!largestFirst)}
        >
          {tr("容量順", "Largest first")}
        </button>
        <span className="push text-xs">
          {tr("計測済み ", "Measured ")}
          {measured.length}/{rows.length} ·{" "}
          {size(measured.reduce((sum, value) => sum + value, 0))}
        </span>
      </div>
      <p>
        {tr(
          "共有 Git オブジェクトを除くディスク使用量の概算です。実行中の変更は再計測で確認してください。",
          "Estimated disk use excludes shared Git objects. Refresh to see ongoing changes.",
        )}
      </p>
      <CandidatePanel
        sessions={visible}
        open={(id) => {
          close();
          navigate(id);
        }}
      />
      <ConflictPreview
        key={JSON.stringify([generation, archivedOnly])}
        sessions={visible}
      />
      {rows.length === 0 && (
        <p>{tr("該当するセッションはありません。", "No matching sessions.")}</p>
      )}
      {rows.map((session) => {
        const usage = results.get(session.id);
        return (
          <section
            key={session.id}
            className="border-t border-solid border-[#39453e] py-3 wrap-anywhere"
          >
            <div className="bar flex-wrap">
              <strong>{session.name}</strong>
              <span className="text-xs">
                {session.archived
                  ? tr("アーカイブ済み", "Archived")
                  : ja(session.state)}
              </span>
              <span className="push font-mono">
                {usage?.usageKiB === null || usage?.usageKiB === undefined
                  ? tr("容量不明", "Size unknown")
                  : size(usage.usageKiB)}
              </span>
              <button
                type="button"
                aria-label={tr("開く ", "Open ") + session.name}
                onClick={() => {
                  close();
                  navigate(session.id);
                }}
              >
                {tr("開く", "Open")}
              </button>
            </div>
            <div className="my-1 text-xs text-[#acbcb2]">{session.cwd}</div>
            <div
              className={usage === null ? "text-xs text-[#f4d5a1]" : "text-xs"}
            >
              {results.has(session.id)
                ? details(usage)
                : tr("再計測してください。", "Refresh to measure.")}
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function WorktreeManager(props: Props) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        title={title}
        aria-label={title}
        onClick={() => setOpen(true)}
      >
        <Folder />
      </button>
      {open &&
        createPortal(
          <Modal title={title} close={close}>
            <Inventory {...props} close={close} />
          </Modal>,
          document.body,
        )}
    </>
  );
}
