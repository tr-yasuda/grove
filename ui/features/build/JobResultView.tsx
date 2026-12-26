import { useEffect, useState } from "react";
import type { JobResult } from "../../../src/modules/build/jobResult.ts";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import { jobRevision } from "./jobRevision.ts";

const SHORT_REVISION_LENGTH = 8;
// Keep a narrow activity column readable, including for minified files.
const CONTEXT_LINES = 2;
const MAX_LINE_CHARS = 320;
function excerpt(text: string, line: number) {
  const source = text.replace(/\r\n?/g, "\n");
  const rows = [];
  let start = 0;
  for (
    let number = 1;
    start <= source.length && number <= line + CONTEXT_LINES;
    number++
  ) {
    const newline = source.indexOf("\n", start);
    const end = newline < 0 ? source.length : newline;
    if (number >= line - CONTEXT_LINES)
      rows.push({
        number,
        text:
          source.slice(start, Math.min(end, start + MAX_LINE_CHARS)) +
          (end - start > MAX_LINE_CHARS ? "…" : ""),
      });
    start = end + 1;
  }
  return rows.some((row) => row.number === line) ? rows : undefined;
}
type Location = JobResult["locations"][number];
function SourceLine({
  session,
  revision,
  location,
}: {
  session: string;
  revision: string;
  location: Location;
}) {
  const { path, line } = location;
  const [rows, setRows] = useState<ReturnType<typeof excerpt>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    // Diagnostics can name files generated during the job. Never fall back
    // to today's worktree or infer existence from a diff buffer.
    void call("snapshotFile", session, revision, path)
      .then((file) => {
        const { exists, text } = file;
        if (!active) return;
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
        const context = excerpt(text, line);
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
  }, [session, revision, path, line]);
  if (error) return <div role="alert">{error}</div>;
  if (!rows) return <output>{tr("読み込み中…", "Loading…")}</output>;
  return (
    <pre>
      {rows.map(({ number, text }) =>
        number === line ? (
          <mark className="bg-[#234d39] text-white" key={number}>
            {number} {text}
            {"\n"}
          </mark>
        ) : (
          <span key={number}>
            {number} {text}
            {"\n"}
          </span>
        ),
      )}
    </pre>
  );
}
export function JobResultView({
  result,
  session,
  observed,
}: {
  result: JobResult;
  session: string;
  observed?: string;
}) {
  const [selected, setSelected] = useState<number>();
  const { command, revision, state, summary, locations } = result;
  const { badge, target } = jobRevision(result, observed);
  const status = {
    unknown: tr("作業ツリー未確認", "Worktree not checked"),
    same: tr("最終確認時と同じ版", "Matches last scan"),
    changed: tr("最終確認時とは異なる版", "Different from last scan"),
  }[badge];
  return (
    <div className="wrap-anywhere">
      <strong>
        {ja(state)} · {command}
      </strong>
      <div>
        <small title={revision}>
          {ja("Before")} {revision.slice(0, SHORT_REVISION_LENGTH)} · {status}
        </small>
      </div>
      {summary && (
        <>
          <small>
            {tr(
              "テストの集計（失敗を優先して1件表示）",
              "One test summary, failures first",
            )}
          </small>
          <pre>{summary}</pre>
        </>
      )}
      {result.quint?.output && (
        <details open={state === "failed"}>
          <summary>
            {tr(
              "Quint の実行結果と反例（出力末尾）",
              "Quint results and counterexamples (output tail)",
            )}
          </summary>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap">
            {result.quint.output}
          </pre>
        </details>
      )}
      {target && (
        <>
          <small>
            {tr(
              "出力にある位置を実行前の版で開く",
              "Show reported lines in the pre-run snapshot",
            )}
          </small>
          {locations.map((location, index) => {
            const label = location.path + ":" + location.line;
            return (
              <div key={label}>
                <button
                  type="button"
                  className="max-w-full text-left whitespace-normal"
                  aria-expanded={selected === index}
                  onClick={() =>
                    setSelected(selected === index ? undefined : index)
                  }
                >
                  {label}
                </button>
                {selected === index && (
                  <SourceLine
                    session={session}
                    revision={target}
                    location={location}
                  />
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
