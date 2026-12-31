import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorError } from "../editor/editorStyles.ts";
import { SelectedCommit } from "./GitCommitHistory.tsx";

type ExclusiveCommitsProps = {
  session: string;
  before: string;
  after: string;
  close: () => void;
};
type ExclusivePage = Awaited<ReturnType<typeof call<"gitExclusiveCommits">>>;
type ComparisonSide = "before" | "after";
type Revisions = Pick<ExclusivePage, "before" | "after">;
type Load = {
  revisions: Revisions;
  side: ComparisonSide;
  cursor: ExclusivePage["next"];
};

type Completion = { load: Load; issue?: "stopped" | "failed" | "changed" };
type ListFocus = "compare" | "retry" | { commitId: string };

const title = tr("片側だけのコミット", "Unique commits");
const shortIdLength = 12;
const sideButtonStyle =
  "aria-pressed:border-grove-green! aria-pressed:bg-grove-sel! aria-disabled:opacity-60";

function RevisionLabel({ selection, id }: { selection: string; id?: string }) {
  const isRef = selection === "HEAD" || selection.startsWith("refs/");
  return (
    <>
      {isRef && (
        <span className="mr-2 font-semibold text-grove-green" title={selection}>
          {selection.replace(/^refs\/(?:heads|remotes|tags)\//, "")}
        </span>
      )}
      {(id || !isRef) && <code>{id ?? selection}</code>}
    </>
  );
}

export function ExclusiveCommits(props: ExclusiveCommitsProps) {
  return (
    <ExclusiveCommitsDialog
      key={JSON.stringify([props.session, props.before, props.after])}
      {...props}
    />
  );
}

function ExclusiveCommitsDialog({
  session,
  before,
  after,
  close,
}: ExclusiveCommitsProps) {
  const [load, setLoad] = useState<Load>({
    revisions: { before, after },
    side: "after",
    cursor: null,
  });
  const [settled, setSettled] = useState<Completion>();
  const [result, setResult] = useState<ExclusivePage>();
  const [resolved, setResolved] = useState<Revisions>();
  const [selected, setSelected] = useState<ExclusivePage["commits"][number]>();
  const cancelLoading = useRef<(() => void) | undefined>(undefined);
  const loadingButton = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const directionId = useId();
  const nextButton = useRef<HTMLButtonElement>(null);
  const compareButton = useRef<HTMLButtonElement>(null);
  const focusOnRender = useRef<ListFocus | undefined>(undefined);
  const pending = load !== settled?.load;
  const issue = pending ? undefined : settled?.issue;
  const canSwitchSide =
    !pending && resolved !== undefined && issue !== "changed";

  function compareAgain() {
    if (pending) return;
    setResolved(undefined);
    setResult(undefined);
    setLoad({ revisions: { before, after }, side: load.side, cursor: null });
  }

  function switchSide(side: ComparisonSide) {
    if (!canSwitchSide || side === load.side) return;
    setResult(undefined);
    setLoad({ revisions: resolved, side, cursor: null });
  }

  useLayoutEffect(() => {
    const focus = focusOnRender.current;
    if (!focus) return;
    focusOnRender.current = undefined;
    if (focus === "compare") compareButton.current?.focus();
    else if (focus === "retry") loadingButton.current?.focus();
    else document.getElementById(listId + focus.commitId)?.focus();
  }, [settled, selected, listId]);
  useEffect(() => {
    let active = true;
    const requestId = crypto.randomUUID();
    function cancel() {
      if (!active) return;
      active = false;
      void call("gitCommitHistoryCancel", session, requestId).catch(() => {});
    }
    cancelLoading.current = cancel;
    void call(
      "gitExclusiveCommits",
      session,
      load.revisions.before,
      load.revisions.after,
      load.side,
      load.cursor,
      requestId,
    ).then(
      (page) => {
        if (!active) return;
        active = false;
        if (
          document.activeElement === loadingButton.current ||
          (load.cursor && document.activeElement === nextButton.current)
        ) {
          const firstCommit = page.commits[0];
          focusOnRender.current =
            firstCommit && !page.changed
              ? { commitId: firstCommit.id }
              : "compare";
        }
        setResolved({ before: page.before, after: page.after });
        if (page.changed) {
          setResult(undefined);
          setSettled({ load, issue: "changed" });
          return;
        }
        setResult((previous) =>
          load.cursor && previous
            ? { ...page, commits: [...previous.commits, ...page.commits] }
            : page,
        );
        setSettled({ load });
      },
      () => {
        if (!active) return;
        active = false;
        if (document.activeElement === nextButton.current)
          focusOnRender.current = "retry";
        setSettled({ load, issue: "failed" });
      },
    );
    return cancel;
  }, [session, load]);

  return (
    <Modal title={title} close={close}>
      <section className="dialog relative flex h-[min(690px,87vh)] w-[min(940px,94vw)] flex-col gap-2 overflow-y-auto p-3 sm:p-4">
        <header className="flex items-start justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{title}</h2>
          <button type="button" className="shrink-0" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        {selected ? (
          <SelectedCommit
            session={session}
            commit={selected}
            path={null}
            back={() => {
              focusOnRender.current = { commitId: selected.id };
              setSelected(undefined);
            }}
          />
        ) : (
          <>
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs text-grove-dim">
              <dt>{tr("比較元", "Base")}</dt>
              <dd className="m-0 wrap-anywhere">
                <RevisionLabel selection={before} id={resolved?.before} />
              </dd>
              <dt>{tr("比較先", "Target")}</dt>
              <dd className="m-0 wrap-anywhere">
                <RevisionLabel selection={after} id={resolved?.after} />
              </dd>
            </dl>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={load.side === "after"}
                aria-disabled={!canSwitchSide}
                className={sideButtonStyle}
                onClick={() => switchSide("after")}
              >
                {tr("比較先のみ", "Target only")}
              </button>
              <button
                type="button"
                aria-pressed={load.side === "before"}
                aria-disabled={!canSwitchSide}
                className={sideButtonStyle}
                onClick={() => switchSide("before")}
              >
                {tr("比較元のみ", "Base only")}
              </button>
              <button
                ref={compareButton}
                type="button"
                aria-disabled={pending}
                className="aria-disabled:opacity-60"
                onClick={compareAgain}
              >
                {tr("再比較", "Compare again")}
              </button>
              {(pending || issue === "stopped" || issue === "failed") && (
                <button
                  ref={loadingButton}
                  type="button"
                  onClick={() => {
                    if (pending) {
                      cancelLoading.current?.();
                      setSettled({ load, issue: "stopped" });
                    } else {
                      setLoad({ ...load });
                    }
                  }}
                >
                  {pending
                    ? tr("読み込みを中止", "Stop loading")
                    : tr("再試行", "Retry")}
                </button>
              )}
            </div>
            <h3 id={directionId} className="m-0 text-xs font-semibold">
              {load.side === "after"
                ? tr(
                    "比較先からのみたどれるコミット",
                    "Commits reachable only from the target",
                  )
                : tr(
                    "比較元からのみたどれるコミット",
                    "Commits reachable only from the base",
                  )}
            </h3>
            {pending && (
              <output>{tr("コミットを読み込み中…", "Loading commits…")}</output>
            )}
            {issue === "changed" && (
              <div role="alert" className={editorError}>
                {tr(
                  "読み込み中に履歴が変わりました。「再比較」を押して一覧を読み直してください。",
                  "History changed while loading. Select Compare again to reload the list.",
                )}
              </div>
            )}
            {issue === "failed" && (
              <div role="alert" className={editorError}>
                {tr(
                  "コミットを取得できませんでした。比較する参照とローカルの Git オブジェクトを確認し、再試行してください。",
                  "Couldn’t load commits. Check the revisions and local Git objects, then try again.",
                )}
              </div>
            )}
            {issue === "stopped" && (
              <output>
                {tr("読み込みを中止しました。", "Loading stopped.")}
              </output>
            )}
            {result?.shallow && (
              <output className="text-xs text-grove-dim">
                {tr(
                  "浅いクローンのため、ローカルにある履歴だけで比較しています。",
                  "This is a shallow clone. The comparison uses only locally available history.",
                )}
              </output>
            )}
            {result && !result.commits.length && !pending && !issue && (
              <output>
                {load.side === "after"
                  ? tr(
                      "比較先だけにあるコミットはありません。",
                      "No commits are unique to the target.",
                    )
                  : tr(
                      "比較元だけにあるコミットはありません。",
                      "No commits are unique to the base.",
                    )}
              </output>
            )}
            {!!result?.commits.length && (
              <ul
                aria-labelledby={directionId}
                className="m-0 min-h-24 flex-1 divide-y divide-grove-line overflow-auto rounded border border-grove-line p-0"
              >
                {result.commits.map((commit) => (
                  <li key={commit.id} className="list-none">
                    <button
                      id={listId + commit.id}
                      type="button"
                      aria-disabled={pending}
                      className="block w-full min-w-0 px-2 py-1.5 text-left aria-disabled:opacity-60"
                      onClick={() => {
                        if (!pending) setSelected(commit);
                      }}
                    >
                      <span className="block wrap-anywhere">
                        {commit.subject || tr("件名なし", "No subject")}
                      </span>
                      <span className="flex flex-wrap gap-x-2 text-xs text-grove-dim">
                        <code title={commit.id}>
                          {commit.id.slice(0, shortIdLength)}
                        </code>
                        <span className="wrap-anywhere">{commit.author}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {result?.next && resolved && !issue && (
              <button
                ref={nextButton}
                type="button"
                className="self-start aria-disabled:opacity-60"
                aria-disabled={pending}
                onClick={() => {
                  if (!pending)
                    setLoad({
                      revisions: resolved,
                      side: load.side,
                      cursor: result.next,
                    });
                }}
              >
                {tr("次の150件を表示", "Show the next 150 commits")}
              </button>
            )}
          </>
        )}
      </section>
    </Modal>
  );
}
