import { useEffect, useState } from "react";
import type { JobLocation } from "../../../src/modules/build/jobLocation.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";

import { SourceExcerpt, sourceExcerpt } from "./SourceExcerpt.tsx";

export function SourceLine({
  session,
  revision,
  location,
  testRunId,
}: {
  session: string;
  revision: string;
  location: JobLocation;
  testRunId?: string;
}) {
  const { path, line } = location;
  const [rows, setRows] = useState<ReturnType<typeof sourceExcerpt>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    // Diagnostics can name files generated during the job. Never fall back
    // to today's worktree or infer existence from a diff buffer.
    const request = testRunId
      ? call("testSource", session, testRunId, revision, path)
      : call("snapshotFile", session, revision, path);
    void request
      .then((file) => {
        if (!active) return;
        if ("unavailable" in file) {
          const reasons = {
            changed: tr(
              "実行前後の Git スナップショットでファイルが異なるため、この行を開けません。",
              "The file differs between the pre-run and post-run Git snapshots.",
            ),
            unchecked: tr(
              "実行後の版を照合できません。閉じて再試行してください。",
              "Couldn't check the post-run snapshot. Close and retry.",
            ),
            filtered: tr(
              "Git フィルターが設定されたファイルの行番号は照合できません。",
              "Line numbers cannot be matched for a file with a Git filter.",
            ),
          };
          setError(reasons[file.unavailable]);
          return;
        }
        const { exists, text } = file;
        if ("symlink" in file && file.symlink) {
          setError(
            tr(
              "シンボリックリンク先の診断行は表示できません。",
              "Source lines aren’t available for symbolic links.",
            ),
          );
          return;
        }
        if (!exists) {
          setError(
            tr(
              "実行前の版にこのファイルはありません。",
              "This file wasn't in the pre-run snapshot.",
            ),
          );
          return;
        }
        const context = sourceExcerpt(text, line);
        if (context) setRows(context);
        else
          setError(
            tr(
              "実行前の版にこの行はありません。",
              "This line wasn't in the pre-run snapshot.",
            ),
          );
      })
      .catch(() => {
        if (active)
          setError(
            tr(
              "実行前の版を開けません。閉じて再試行してください。",
              "Couldn't open the snapshot. Close and retry.",
            ),
          );
      });
    return () => {
      active = false;
    };
  }, [session, revision, path, line, testRunId]);
  if (error) return <div role="alert">{error}</div>;
  if (!rows) return <output>{tr("読み込み中…", "Loading…")}</output>;
  return (
    <>
      {testRunId && <small>{tr("実行前のコード", "Pre-run code")}</small>}
      <SourceExcerpt rows={rows} line={line} />
      {testRunId && (
        <small>
          {tr(
            "実行中に元に戻された変更や Git の変換で生じた行のずれは検出できません。",
            "Line shifts from reverted edits or Git filters cannot be detected.",
          )}
        </small>
      )}
    </>
  );
}
