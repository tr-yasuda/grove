import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Point } from "../../../src/modules/activity/records.ts";
import { call } from "../../shared/bridge.ts";
import { english, ja, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorError } from "./editorStyles.ts";
import {
  GitCommitHistory,
  commitHistoryTitle,
} from "../review/GitCommitHistory.tsx";
import { ReadOnlyDiff } from "./ReadOnlyDiff.tsx";

export const fileHistoryTitle = tr("ファイルの変更履歴", "File history");
const checkpointTime = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "short",
  timeStyle: "medium",
});
const SHORT_REVISION_LENGTH = 7;
export type ApplyCheckpoint = (
  revision: string,
  text: string,
  signal: AbortSignal,
) => Promise<void>;
export const checkpointAttributesUnavailable = tr(
  "Git の変換設定を確認できないため、本文の比較だけできます。",
  "Git text conversion settings couldn’t be checked. The checkpoint is available for comparison only.",
);
export const checkpointConversionMessage = tr(
  "Git の変換設定があるため、過去の本文で置き換えられません。必要な箇所をコピーしてください。",
  "Git text conversion is configured. Copy the lines you need from the checkpoint.",
);

export function FileHistory({
  session,
  path,
  points,
  current,
  language,
  apply,
  close,
}: {
  session: string;
  path: string;
  points: readonly Point[];
  current: string;
  language: string;
  apply?: ApplyCheckpoint;
  close: () => void;
}) {
  const [selected, select] = useState(0);
  const [history, showHistory] = useState(false);
  const selectId = useId();
  const point = points[selected];
  return (
    <Modal title={fileHistoryTitle} close={close}>
      <section className="dialog relative flex h-[min(620px,78vh)] w-[min(1000px,94vw)] flex-col gap-3 p-4">
        <header className="min-w-0">
          <h2 className="m-0 text-sm font-semibold">{fileHistoryTitle}</h2>
          <div className="ellipsis font-mono text-grove-dim" title={path}>
            {path}
          </div>
          <small className="block text-grove-dim">
            {tr(
              "Git に記録された本文を比較します。記録に残っていない当時の変換設定は確認できません。",
              "Compare the text stored in Git. Conversion settings outside the checkpoint can’t be recovered.",
            )}
          </small>
        </header>
        {point ? (
          <>
            <div className="flex items-center gap-2">
              <label htmlFor={selectId}>
                {tr("チェックポイント", "Checkpoint")}
              </label>
              <select
                id={selectId}
                className="max-w-[36rem] min-w-0 flex-1 border border-grove-line bg-grove-dark p-1"
                value={selected}
                onChange={(event) => select(Number(event.target.value))}
              >
                {points.map(({ label, time, rev }, index) => (
                  <option key={index} value={index} title={rev}>
                    {ja(label)} {checkpointTime.format(time)} ·{" "}
                    {rev.slice(0, SHORT_REVISION_LENGTH)}
                  </option>
                ))}
              </select>
            </div>
            <CheckpointComparison
              key={point.rev}
              session={session}
              revision={point.rev}
              path={path}
              current={current}
              language={language}
              apply={apply}
            />
          </>
        ) : (
          <output>
            {tr(
              "このセッションにチェックポイントがありません。",
              "This session has no checkpoints.",
            )}
          </output>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => showHistory(true)}>
            {commitHistoryTitle}
          </button>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        {history && (
          <GitCommitHistory
            session={session}
            path={path}
            close={() => showHistory(false)}
          />
        )}
      </section>
    </Modal>
  );
}

function CheckpointComparison({
  session,
  revision,
  path,
  current,
  language,
  apply,
}: {
  session: string;
  revision: string;
  path: string;
  current: string;
  language: string;
  apply?: ApplyCheckpoint;
}) {
  const [recorded, setRecorded] = useState<
    | { text: string; blocked?: "lfs" | "transformed" | "unchecked" }
    | { error: string }
  >();
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState("");
  const pendingApply = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => pendingApply.current?.abort(), []);
  useEffect(() => {
    let active = true;
    void call("checkpointFile", session, revision, path).then(
      ({ exists, symlink, text, blocked }) => {
        if (!active) return;
        if (symlink)
          setRecorded({
            error: tr(
              "この時点のパスはシンボリックリンクです。",
              "This path was a symbolic link at this checkpoint.",
            ),
          });
        else if (!exists)
          setRecorded({
            error: tr(
              "この時点に同じパスのファイルがありません。",
              "There was no file at this path at this checkpoint.",
            ),
          });
        else setRecorded({ text, blocked });
      },
      () => {
        if (active)
          setRecorded({
            error: tr(
              "この時点のファイルを読み込めませんでした。",
              "Couldn’t read the file at this checkpoint.",
            ),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [session, revision, path]);
  if (!recorded) return <output>{tr("読み込み中…", "Loading…")}</output>;
  if ("error" in recorded)
    return (
      <div role="alert" className={editorError}>
        {recorded.error}
      </div>
    );
  const historical = recorded.text;
  const sameContents =
    historical === current ||
    historical.replace(/\r\n/g, "\n") === current.replace(/\r\n/g, "\n");
  async function applyHistoricalText() {
    if (!apply || pendingApply.current) return;
    const controller = new AbortController();
    pendingApply.current = controller;
    setApplying(true);
    setApplyError("");
    try {
      await apply(revision, historical, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setApplyError(error instanceof Error ? error.message : String(error));
    } finally {
      pendingApply.current = undefined;
      if (!controller.signal.aborted) setApplying(false);
    }
  }
  return (
    <>
      <ReadOnlyDiff
        before={historical}
        after={current}
        path={path}
        language={language}
        originalLabel={tr("過去の本文", "Checkpoint text")}
        modifiedLabel={tr("現在の編集内容", "Current editor text")}
      />
      {sameContents && (
        <output className="text-grove-dim">
          {historical === current
            ? tr("本文に差分はありません。", "The file contents are identical.")
            : tr(
                "本文の違いは改行コードだけです。",
                "Only the line endings differ.",
              )}
        </output>
      )}
      <details>
        <summary className="cursor-pointer text-grove-dim">
          {tr("コピー用の本文", "Text to copy")}
        </summary>
        <textarea
          className="mt-1 block h-20 w-full resize-none rounded border border-grove-line bg-grove-dark p-2 font-mono"
          aria-label={tr("コピーする過去の本文", "Checkpoint text to copy")}
          readOnly
          value={historical}
        />
      </details>
      {applyError && (
        <div role="alert" className={editorError}>
          {applyError}
        </div>
      )}
      {recorded.blocked && (
        <output className="text-grove-dim">
          {recorded.blocked === "lfs"
            ? tr(
                "この時点に記録されているのは Git LFS のポインタです。過去の本文で置き換えられません。",
                "The checkpoint contains a Git LFS pointer. Its contents can’t replace the editor text.",
              )
            : recorded.blocked === "unchecked"
              ? checkpointAttributesUnavailable
              : checkpointConversionMessage}
        </output>
      )}
      {apply && !recorded.blocked && !sameContents && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="border border-grove-line text-grove-green"
            disabled={applying}
            onClick={() => void applyHistoricalText()}
          >
            {applying
              ? tr("確認中…", "Checking…")
              : tr("過去の本文で置き換え", "Replace editor text")}
          </button>
          <small className="text-grove-dim">
            {tr(
              "保存前の編集として取り込みます。元に戻せます。",
              "Applies as an unsaved edit that you can undo.",
            )}
          </small>
        </div>
      )}
    </>
  );
}
