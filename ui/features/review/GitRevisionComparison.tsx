import { useEffect, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { editorError } from "../editor/editorStyles.ts";
import { compareGitCommits } from "../settings/keyboard.ts";
import { GitCommitHistory, commitHistoryTitle } from "./GitCommitHistory.tsx";
import { GitComparisonFiles, type Comparison } from "./GitComparisonFiles.tsx";
import {
  RevisionChoice,
  revisionSelection,
  type RefChoice,
} from "./GitRevisionChoice.tsx";

type ComparisonState =
  | { loading: true }
  | { comparison: Comparison }
  | { error: true };

export function GitRevisionComparison({
  session,
  base,
  repository,
  close,
}: {
  session: string;
  base: string;
  repository: string;
  close: () => void;
}) {
  const [before, setBefore] = useState<RefChoice>({ value: "oid", oid: base });
  const [after, setAfter] = useState<RefChoice>({ value: "HEAD", oid: "" });
  const [refs, setRefs] = useState<string[] | "error">();
  const [history, showHistory] = useState(false);
  const [filter, setFilter] = useState("");
  const [result, setResult] = useState<ComparisonState>();
  const active = useDialogLifetime();
  const pending = result !== undefined && "loading" in result;
  const availableRefs = refs === "error" ? undefined : refs;
  const beforeSelection = revisionSelection(before);
  const afterSelection = revisionSelection(after);

  useEffect(() => {
    let current = true;
    void call("gitRevisionRefs", session).then(
      (items) => {
        if (current) setRefs(items);
      },
      () => {
        if (current) setRefs("error");
      },
    );
    return () => {
      current = false;
    };
  }, [session]);

  async function compare() {
    if (pending || !beforeSelection || !afterSelection) return;
    setResult({ loading: true });
    try {
      const comparison = await call(
        "gitRevisionComparison",
        session,
        beforeSelection,
        afterSelection,
      );
      if (active.current) setResult({ comparison });
    } catch {
      if (active.current) setResult({ error: true });
    }
  }

  return (
    <section className="dialog relative flex h-[min(650px,78vh)] w-[min(1100px,95vw)] flex-col gap-3 p-3 sm:p-4">
      <header className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 text-sm font-semibold">{ja(compareGitCommits)}</h2>
          <div className="ellipsis text-xs text-grove-dim" title={repository}>
            {repository}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          <button type="button" onClick={() => showHistory(true)}>
            {commitHistoryTitle}
          </button>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </header>
      <form
        className="grid grid-cols-2 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          void compare();
        }}
      >
        <RevisionChoice
          label={tr("比較元", "Base")}
          oidLabel={tr("比較元のコミット ID", "Base commit ID")}
          choice={before}
          setChoice={setBefore}
          refs={availableRefs}
          pending={pending}
        />
        <RevisionChoice
          label={tr("比較先", "Target")}
          oidLabel={tr("比較先のコミット ID", "Target commit ID")}
          choice={after}
          setChoice={setAfter}
          refs={availableRefs}
          pending={pending}
        />
        <button
          type="submit"
          className="col-span-2 justify-self-end border border-grove-line text-grove-green sm:col-span-1 sm:mt-5"
          aria-disabled={pending}
          disabled={!beforeSelection || !afterSelection}
        >
          {tr("比較する", "Compare")}
        </button>
      </form>
      {refs === "error" && (
        <output className="text-grove-dim">
          {tr(
            "ブランチとタグを取得できませんでした。コミット ID で比較するか、開き直してください。",
            "Branches and tags couldn’t be loaded. Use commit IDs or reopen the comparison.",
          )}
        </output>
      )}
      {!refs && (
        <output className="text-grove-dim">
          {tr("ブランチとタグを読み込み中…", "Loading branches and tags…")}
        </output>
      )}
      {pending && (
        <output>{tr("コミットを比較中…", "Comparing commits…")}</output>
      )}
      {result && "error" in result && (
        <div role="alert" className={editorError}>
          {tr(
            "比較を読み込めませんでした。コミット ID、ブランチとタグ、および必要な Git オブジェクトがローカルにあるかを確認してください。",
            "Couldn’t load the comparison. Check the commit IDs, branches and tags, and whether the Git objects are available locally.",
          )}
        </div>
      )}
      {result && "comparison" in result && (
        <GitComparisonFiles
          session={session}
          comparison={result.comparison}
          filter={filter}
          setFilter={setFilter}
        />
      )}
      {history && (
        <GitCommitHistory
          session={session}
          initialChoice={afterSelection ? after : undefined}
          close={() => showHistory(false)}
        />
      )}
    </section>
  );
}
