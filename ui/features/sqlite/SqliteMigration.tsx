import { useId, useLayoutEffect, useRef, useState } from "react";
import { tr } from "../../shared/ja.ts";
import { editorPanel } from "../editor/editorStyles.ts";
import { MigrationReport } from "./MigrationReport.tsx";
import { visibleName } from "./snapshotComparisonText.ts";
import {
  runSnapshotMigration,
  type MigrationResult,
} from "./runSnapshotMigration.ts";

type TrialState =
  | MigrationResult
  | { kind: "running" | "cancelled" | "targetMissing" };

const trialAlerts = {
  targetMissing: tr(
    "静止コピーがファイル一覧からなくなりました。選び直してください。",
    "The snapshot is no longer in the file list. Select another snapshot.",
  ),
  unsafe: tr(
    "WAL やジャーナルが不要な静止コピーを選び直してください。",
    "Choose a standalone snapshot without WAL or journal files.",
  ),
  changed: tr(
    "読み取り中に静止コピーまたは保存先が変わりました。コピーの作成後に再試行してください。",
    "The snapshot or its directory changed while reading. Retry once the copy is complete.",
  ),
  invalid: tr(
    "SQLite の静止コピーを認識できませんでした。別のコピーを選んでください。",
    "This is not a recognized SQLite snapshot. Select another copy.",
  ),
  unreadable: tr(
    "静止コピーを読み取れませんでした。作業ツリーにある 8 MiB 以下の通常ファイルを選んでください。",
    "Could not read the snapshot. Select a regular file in this worktree, up to 8 MiB.",
  ),
  timedOut: tr(
    "SQLite の処理が8秒を超えたため試行を停止しました。",
    "The trial stopped because SQLite took longer than eight seconds.",
  ),
};

function trialOutput(result: TrialState) {
  if (
    "foreignKeysBefore" in result ||
    result.kind === "failed" ||
    result.kind === "invalidSource"
  )
    return <MigrationReport result={result} />;
  if (result.kind === "running")
    return <output>{tr("試行中…", "Running trial…")}</output>;
  if (result.kind === "cancelled")
    return <output>{tr("試行を中止しました。", "Trial cancelled.")}</output>;
  return (
    <p role="alert" className="m-0 text-[#ffd4c9]">
      {trialAlerts[result.kind]}
    </p>
  );
}

export default function SqliteMigration({
  session,
  opener,
  source,
  files,
}: {
  session: string;
  opener: React.RefObject<HTMLButtonElement | null>;
  source: string;
  files: readonly string[];
}) {
  const title = tr("SQLite の移行を試す", "Try a SQLite migration");
  const snapshotId = useId();
  const [path, setPath] = useState("");
  const [result, setResult] = useState<TrialState>();
  const pending = useRef<AbortController | undefined>(undefined);
  const snapshotSelect = useRef<HTMLSelectElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement === opener.current)
      snapshotSelect.current?.focus();
  }, [opener]);
  useLayoutEffect(() => () => pending.current?.abort(), [session, path]);

  const paths = files.filter((file) => /\.(db|sqlite3?)$/i.test(file));
  const selected = paths.includes(path);
  const snapshotLabel = selected ? visibleName(path) : undefined;
  if (path && !selected) {
    setPath("");
    setResult({ kind: "targetMissing" });
  }

  function finish(reply: TrialState) {
    if (document.activeElement === cancelButton.current)
      runButton.current?.focus();
    setResult(reply);
  }

  async function run() {
    if (!selected || (pending.current && !pending.current.signal.aborted))
      return;
    const request = new AbortController();
    pending.current = request;
    setResult({ kind: "running" });
    try {
      const reply = await runSnapshotMigration(
        session,
        path,
        source,
        request.signal,
      );
      if (!request.signal.aborted) finish(reply);
    } catch {
      if (!request.signal.aborted) finish({ kind: "failed" });
    } finally {
      if (pending.current === request) pending.current = undefined;
    }
  }

  return (
    <section aria-label={title} className={`grid min-w-0 gap-2 ${editorPanel}`}>
      <h2 className="m-0 text-sm font-medium">{title}</h2>
      <p className="m-0 text-xs text-[#b7c6bd]">
        {tr(
          "試行に読み込むのは選んだコピー1つです。ATTACH は試行内の仮想ファイルを使います。",
          "The trial loads one snapshot. ATTACH uses files in the trial’s virtual filesystem.",
        )}
      </p>
      <form
        className="flex min-w-0 flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <div className="grid w-64 max-w-full min-w-0 gap-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <label htmlFor={snapshotId}>{tr("静止コピー", "Snapshot")}</label>
            {snapshotLabel && (
              <code className="min-w-0 max-w-full whitespace-pre-wrap wrap-anywhere text-[#c3d2cb]">
                {snapshotLabel}
              </code>
            )}
          </div>
          <select
            id={snapshotId}
            ref={snapshotSelect}
            value={path}
            title={snapshotLabel}
            className="w-full min-w-0 max-w-full rounded border border-grove-line bg-[#17231c] p-1.5"
            onChange={(event) => {
              pending.current?.abort();
              setPath(event.currentTarget.value);
              setResult(undefined);
            }}
          >
            <option value="">
              {tr("静止コピーを選択", "Select a snapshot")}
            </option>
            {paths.map((file) => (
              <option key={file} value={file}>
                {visibleName(file)}
              </option>
            ))}
          </select>
        </div>
        <button
          ref={runButton}
          type="submit"
          disabled={!selected}
          aria-disabled={result?.kind === "running" || undefined}
          className="shrink-0 rounded border border-[#45604e] bg-[#263d30] px-2 py-1 enabled:hover:bg-[#31493b] disabled:opacity-55 aria-disabled:opacity-55"
        >
          {tr("SQL を試す", "Try SQL")}
        </button>
        {result?.kind === "running" && (
          <button
            ref={cancelButton}
            type="button"
            onClick={() => {
              pending.current?.abort();
              finish({ kind: "cancelled" });
            }}
          >
            {tr("中止", "Cancel")}
          </button>
        )}
      </form>
      {paths.length === 0 && (
        <p className="m-0">
          {tr(
            "同じ作業ツリーのファイル一覧に静止コピーを用意してください。",
            "Add a standalone SQLite snapshot to this worktree’s file list.",
          )}
        </p>
      )}
      {result && trialOutput(result)}
    </section>
  );
}
