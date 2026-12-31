import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { editorError } from "../editor/editorStyles.ts";
import { compareGitCommits } from "../settings/keyboard.ts";
import { CherryPickConfirmation } from "./CherryPickConfirmation.tsx";
import { ExclusiveCommits } from "./ExclusiveCommits.tsx";
import { GitCommitHistory, commitHistoryTitle } from "./GitCommitHistory.tsx";
import { GitComparisonFiles, type Comparison } from "./GitComparisonFiles.tsx";
import {
  RevisionChoice,
  revisionSelection,
  type RefChoice,
} from "./GitRevisionChoice.tsx";

type ComparisonState =
  | { loading: true }
  | {
      comparison: Comparison;
      cherryPick?: { base: string; token: string; subject: string };
    }
  | { error: "compare" | "parent" | "replacements" };

export function GitRevisionComparison({
  session,
  sessionName,
  base,
  repository,
  close,
  openSession,
  openRecovery,
}: {
  session: string;
  sessionName: string;
  base: string;
  repository: string;
  close: () => void;
  openSession: (id: string) => void;
  openRecovery: () => void;
}) {
  const [before, setBefore] = useState<RefChoice>({ value: "oid", oid: base });
  const [after, setAfter] = useState<RefChoice>({ value: "HEAD", oid: "" });
  const [refs, setRefs] = useState<string[] | "error">();
  const [exclusive, showExclusive] = useState(false);
  const [history, showHistory] = useState(false);
  const [filter, setFilter] = useState("");
  const [result, setResult] = useState<ComparisonState>();
  const [confirming, setConfirming] = useState(false);
  const [parentMode, showParentMode] = useState(false);
  const previewToken = useRef<string>(undefined);
  const requestInFlight = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterHistory = useRef(false);
  const parentCompare = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const comparison = result && "comparison" in result ? result : undefined;
  const cherryPick = comparison?.cherryPick;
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
      const token = previewToken.current;
      previewToken.current = undefined;
      if (token) void call("cancelCherryPick", session, token).catch(() => {});
    };
  }, [session]);

  useEffect(() => {
    if (!confirming && returnFocus.current) {
      returnFocus.current = false;
      parentCompare.current?.focus();
    }
  }, [confirming]);

  useLayoutEffect(() => {
    if (!history && focusAfterHistory.current) {
      focusAfterHistory.current = false;
      heading.current?.focus();
    }
  }, [history]);

  function clearPreview() {
    const token = previewToken.current;
    previewToken.current = undefined;
    if (token) void call("cancelCherryPick", session, token).catch(() => {});
  }

  async function compare() {
    if (
      requestInFlight.current ||
      history ||
      confirming ||
      !beforeSelection ||
      !afterSelection
    )
      return;
    requestInFlight.current = true;
    clearPreview();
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
      if (active.current) setResult({ error: "compare" });
    } finally {
      requestInFlight.current = false;
    }
  }

  async function compareWithParent(selection: string) {
    if (requestInFlight.current || confirming || !selection) return;
    requestInFlight.current = true;
    clearPreview();
    showParentMode(true);
    const token = crypto.randomUUID();
    previewToken.current = token;
    setResult({ loading: true });
    try {
      const preview = await call(
        "previewCherryPick",
        session,
        selection,
        token,
      );
      if (!active.current || previewToken.current !== token) return;
      if (preview.status === "replacements")
        setResult({ error: preview.status });
      else {
        setResult({
          comparison: preview.comparison,
          cherryPick: { base: preview.base, subject: preview.subject, token },
        });
      }
    } catch {
      if (active.current && previewToken.current === token)
        setResult({ error: "parent" });
    } finally {
      requestInFlight.current = false;
    }
  }

  return (
    <section
      className={`dialog relative flex flex-col gap-3 p-3 sm:p-4 ${
        confirming
          ? "max-h-[78vh] w-[min(570px,95vw)]"
          : "h-[min(650px,78vh)] w-[min(1100px,95vw)]"
      }`}
    >
      <header className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 ref={heading} tabIndex={-1} className="m-0 text-sm font-semibold">
            {ja(compareGitCommits)}
          </h2>
          <div className="ellipsis text-xs text-grove-dim" title={repository}>
            {repository}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          <button
            type="button"
            disabled={pending || confirming}
            onClick={() => {
              if (!requestInFlight.current) showHistory(true);
            }}
          >
            {commitHistoryTitle}
          </button>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
      </header>
      {confirming && comparison && cherryPick ? (
        <CherryPickConfirmation
          session={session}
          sessionName={sessionName}
          commit={comparison.comparison.after}
          {...cherryPick}
          back={() => {
            clearPreview();
            setResult({ comparison: comparison.comparison });
            returnFocus.current = true;
            setConfirming(false);
          }}
          openSession={openSession}
          openRecovery={openRecovery}
        />
      ) : (
        <>
          <form
            className="grid grid-cols-2 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              if (parentMode) void compareWithParent(afterSelection);
              else void compare();
            }}
          >
            {parentMode ? (
              <p className="m-0">
                <span className="block text-grove-dim">
                  {tr("比較元", "Base")}
                </span>
                {tr("比較先の第1親", "First parent of target")}
              </p>
            ) : (
              <RevisionChoice
                label={tr("比較元", "Base")}
                oidLabel={tr("比較元のコミット ID", "Base commit ID")}
                choice={before}
                setChoice={setBefore}
                refs={availableRefs}
                pending={pending}
              />
            )}
            <RevisionChoice
              label={tr("比較先", "Target")}
              oidLabel={tr("比較先のコミット ID", "Target commit ID")}
              choice={after}
              setChoice={(choice) => {
                if (requestInFlight.current) return;
                if (parentMode) setResult(undefined);
                clearPreview();
                setAfter(choice);
              }}
              refs={availableRefs}
              pending={pending}
            />
            <div className="col-span-2 flex flex-wrap justify-end gap-2 sm:col-span-1 sm:mt-5">
              {!parentMode && (
                <button
                  type="button"
                  disabled={pending || !beforeSelection || !afterSelection}
                  onClick={() => {
                    if (!requestInFlight.current) showExclusive(true);
                  }}
                >
                  {tr("片側だけのコミット", "Unique commits")}
                </button>
              )}
              {parentMode ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (requestInFlight.current) return;
                    clearPreview();
                    setResult(undefined);
                    showParentMode(false);
                  }}
                >
                  {tr("比較元を選ぶ", "Choose a base")}
                </button>
              ) : (
                <button
                  type="submit"
                  className="border border-grove-line text-grove-green"
                  aria-disabled={pending}
                  disabled={!beforeSelection || !afterSelection}
                >
                  {tr("比較する", "Compare")}
                </button>
              )}
              <button
                type="button"
                ref={parentCompare}
                className="border border-grove-line"
                disabled={pending || !afterSelection}
                onClick={() => void compareWithParent(afterSelection)}
              >
                {tr("親と比較する", "Compare with parent")}
              </button>
            </div>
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
              {result.error === "replacements"
                ? tr(
                    "Git の置換参照があるため取り込めません。置換参照のないリポジトリでやり直してください。",
                    "This repository has Git replacement refs. Use a repository without replacement refs to cherry-pick.",
                  )
                : result.error === "parent"
                  ? tr(
                      "親との差分を読み込めませんでした。親が1つあるコミットを選び、必要な Git オブジェクトがローカルにあるか確認してください。",
                      "Couldn’t compare with the parent. Choose a commit with one parent and check that the Git objects are available locally.",
                    )
                  : tr(
                      "比較を読み込めませんでした。コミット ID、ブランチとタグ、および必要な Git オブジェクトがローカルにあるかを確認してください。",
                      "Couldn’t load the comparison. Check the commit IDs, branches and tags, and whether the Git objects are available locally.",
                    )}
            </div>
          )}
          {comparison && (
            <>
              {cherryPick && (
                <button
                  type="button"
                  className="self-end border border-grove-line text-grove-green"
                  onClick={() => {
                    if (
                      !requestInFlight.current &&
                      previewToken.current === cherryPick.token
                    )
                      setConfirming(true);
                  }}
                >
                  {tr(
                    "新規セッションに取り込む",
                    "Cherry-pick into new session",
                  )}
                </button>
              )}
              <GitComparisonFiles
                session={session}
                comparison={comparison.comparison}
                baseLabel={
                  parentMode
                    ? tr("第1親コミット", "First parent commit")
                    : undefined
                }
                filter={filter}
                setFilter={setFilter}
              />
            </>
          )}
        </>
      )}
      {exclusive && beforeSelection && afterSelection && (
        <ExclusiveCommits
          session={session}
          before={beforeSelection}
          after={afterSelection}
          close={() => showExclusive(false)}
        />
      )}
      {history && (
        <GitCommitHistory
          session={session}
          initialChoice={afterSelection ? after : undefined}
          compareForCherryPick={(commit) => {
            focusAfterHistory.current = true;
            setAfter({ value: "oid", oid: commit });
            setFilter("");
            showHistory(false);
            void compareWithParent(commit);
          }}
          close={() => showHistory(false)}
        />
      )}
    </section>
  );
}
