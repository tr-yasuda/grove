import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { english, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorError } from "../editor/editorStyles.ts";
import { GitComparisonFiles } from "./GitComparisonFiles.tsx";
import {
  RevisionChoice,
  revisionSelection,
  type RefChoice,
} from "./GitRevisionChoice.tsx";

export const commitHistoryTitle = tr("コミット履歴", "Commit history");
const commitDate = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
});
const shortIdLength = 12;
type History = Awaited<ReturnType<typeof call<"gitCommitHistory">>>;
type Commit = History["commits"][number];
export type LoadedHistoryStart = { selection: string; fallbackFrom?: string };
const sessionHeadChoice = { value: "HEAD", oid: "" };
type CommitChanges = Awaited<
  ReturnType<typeof call<"gitCommitHistoryChanges">>
>;

export function GitCommitHistory({
  session,
  path = null,
  initialChoice = sessionHeadChoice,
  fallbackToSessionHead = false,
  compareForCherryPick,
  onLoaded,
  close,
}: {
  session: string;
  path?: string | null;
  initialChoice?: RefChoice;
  fallbackToSessionHead?: boolean;
  compareForCherryPick?: (commit: string) => void;
  onLoaded?: (start: LoadedHistoryStart) => void;
  close: () => void;
}) {
  const [initial] = useState(initialChoice);
  const [chosen, choose] = useState<RefChoice>();
  const [refs, setRefs] = useState<string[] | "error">();
  const [submitted, submit] = useState<{ selection: string }>();
  const [history, setHistory] = useState<History | "error">();
  const [query, search] = useState("");
  const [commit, select] = useState<Commit>();
  const lastCommit = useRef<string | undefined>(undefined);
  const searchId = useId();

  const missingBranch =
    fallbackToSessionHead &&
    initial.value.startsWith("refs/heads/") &&
    Array.isArray(refs) &&
    !refs.includes(initial.value)
      ? initial.value
      : undefined;
  const defaultChoice = missingBranch ? sessionHeadChoice : initial;
  const choice = chosen ?? defaultChoice;
  const startingPoint =
    submitted?.selection ?? revisionSelection(defaultChoice);
  const waitingForRefs = fallbackToSessionHead && refs === undefined;

  useEffect(() => {
    let active = true;
    const request = crypto.randomUUID();
    void call("gitCommitHistoryRefs", session, request).then(
      (items) => {
        if (active) setRefs(items);
      },
      () => {
        if (active) setRefs("error");
      },
    );
    return () => {
      active = false;
      void call("gitCommitHistoryCancel", session, request).catch(() => {});
    };
  }, [session]);
  useEffect(() => {
    if (waitingForRefs) return;
    let active = true;
    const request = crypto.randomUUID();
    void call("gitCommitHistory", session, startingPoint, path, request).then(
      (loaded) => {
        if (active) {
          setHistory(loaded);
          onLoaded?.({
            selection: startingPoint,
            fallbackFrom: startingPoint === "HEAD" ? missingBranch : undefined,
          });
        }
      },
      () => {
        if (active) setHistory("error");
      },
    );
    return () => {
      active = false;
      void call("gitCommitHistoryCancel", session, request).catch(() => {});
    };
  }, [
    session,
    submitted,
    startingPoint,
    waitingForRefs,
    missingBranch,
    path,
    onLoaded,
  ]);

  useLayoutEffect(() => {
    if (commit || !lastCommit.current) return;
    const button = document.getElementById(searchId + lastCommit.current);
    (button ?? document.getElementById(searchId))?.focus();
  }, [commit, searchId]);

  const selection = revisionSelection(choice);
  const loaded = history !== "error" ? history : undefined;
  const words = query.toLowerCase().trim().split(/\s+/);
  const matches = loaded?.commits.filter(({ id, author, subject }) => {
    const searchable = [id, author, subject].join(" ").toLowerCase();
    return words.every((word) => searchable.includes(word));
  });

  return (
    <Modal title={commitHistoryTitle} close={close}>
      <section className="dialog relative flex h-[min(690px,87vh)] w-[min(940px,94vw)] flex-col gap-3 p-3 sm:p-4">
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="m-0 text-sm font-semibold">{commitHistoryTitle}</h2>
            {path && (
              <code className="block text-xs text-grove-dim wrap-anywhere">
                {path}
              </code>
            )}
          </div>
          <button type="button" className="shrink-0" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        {commit ? (
          <SelectedCommit
            key={commit.id}
            session={session}
            commit={commit}
            path={path}
            compareForCherryPick={compareForCherryPick}
            back={() => select(undefined)}
          />
        ) : (
          <>
            <form
              className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!selection) return;
                setHistory(undefined);
                submit({ selection });
              }}
            >
              <RevisionChoice
                label={tr("履歴の起点", "History starting point")}
                oidLabel={tr("起点のコミット ID", "Starting commit ID")}
                choice={choice}
                setChoice={choose}
                refs={refs === "error" ? undefined : refs}
                pending={waitingForRefs}
              />
              <button
                type="submit"
                className="border border-grove-line text-grove-green"
                disabled={waitingForRefs || !selection}
              >
                {tr("履歴を読み込む", "Load history")}
              </button>
            </form>
            {refs === "error" && (
              <output className="text-grove-dim">
                {tr(
                  "ブランチとタグを取得できませんでした。HEAD かコミット ID を使えます。",
                  "Couldn’t load branches and tags. You can use HEAD or a commit ID.",
                )}
              </output>
            )}
            {missingBranch && startingPoint === "HEAD" && (
              <output className="text-grove-dim">
                {tr(
                  "元のブランチが見つからないため、セッションの HEAD を履歴の起点にしました。",
                  "The original branch is missing. History starts at the session’s HEAD.",
                )}
              </output>
            )}
            {history === "error" ? (
              <div role="alert" className={editorError}>
                {tr(
                  "履歴を取得できませんでした。起点とローカルの Git オブジェクトを確認し、再度読み込んでください。",
                  "Couldn’t load history. Check the starting point and local Git objects, then try again.",
                )}
              </div>
            ) : !loaded ? (
              <output>{tr("履歴を読み込み中…", "Loading history…")}</output>
            ) : (
              <>
                <div className="text-xs text-grove-dim wrap-anywhere">
                  {tr("読み込んだ起点", "Loaded starting point")}{" "}
                  <code>{loaded.tip}</code>
                </div>
                {(loaded.limited || loaded.shallow || path) && (
                  <div className="text-xs text-grove-dim">
                    {loaded.limited && (
                      <div>
                        {tr(
                          `直近の ${loaded.commits.length} 件を表示しています。別の起点を選ぶと以前の履歴を確認できます。`,
                          `Showing the latest ${loaded.commits.length} commits. Choose another starting point to view earlier history.`,
                        )}
                      </div>
                    )}
                    {loaded.shallow && (
                      <div>
                        {tr(
                          "浅いクローンのため、ローカルにある範囲の履歴を表示します。",
                          "This is a shallow clone. History is limited to the locally available range.",
                        )}
                      </div>
                    )}
                    {path && (
                      <div>
                        {tr(
                          "同じパスの履歴を表示します。ディレクトリだった期間は配下の変更も含みます。改名前のパスは別に確認してください。",
                          "Shows changes at this path and changes beneath it when it was a folder. Check earlier paths separately for renames.",
                        )}
                      </div>
                    )}
                  </div>
                )}
                <label className="grid gap-1">
                  <span>
                    {tr("表示中のコミットを検索", "Search displayed commits")}
                  </span>
                  <input
                    id={searchId}
                    className="m-0"
                    value={query}
                    onChange={(event) => search(event.target.value)}
                  />
                </label>
                {matches?.length ? (
                  <ul className="m-0 min-h-0 flex-1 divide-y divide-grove-line overflow-auto rounded border border-grove-line p-0">
                    {matches.map((entry) => {
                      const timestamp = new Date(entry.date);
                      const date = Number.isNaN(timestamp.getTime())
                        ? entry.date
                        : commitDate.format(timestamp);
                      return (
                        <li key={entry.id} className="list-none">
                          <button
                            id={searchId + entry.id}
                            type="button"
                            className="block w-full min-w-0 px-2 py-1.5 text-left"
                            onClick={() => {
                              lastCommit.current = entry.id;
                              select(entry);
                            }}
                          >
                            <span className="block wrap-anywhere">
                              {entry.subject || tr("件名なし", "No subject")}
                            </span>
                            <span className="flex flex-wrap gap-x-2 text-xs text-grove-dim">
                              <code title={entry.id}>
                                {entry.id.slice(0, shortIdLength)}
                              </code>
                              {entry.author}
                              <time dateTime={entry.date}>{date}</time>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <output>
                    {loaded.commits.length
                      ? tr(
                          "検索条件に一致するコミットはありません。",
                          "No displayed commits match the search.",
                        )
                      : tr(
                          "この起点に該当するコミットはありません。",
                          "No commits match this starting point.",
                        )}
                  </output>
                )}
              </>
            )}
          </>
        )}
      </section>
    </Modal>
  );
}

function SelectedCommit({
  session,
  commit,
  path,
  compareForCherryPick,
  back,
}: {
  session: string;
  commit: Commit;
  path: string | null;
  compareForCherryPick?: (commit: string) => void;
  back: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [result, setResult] = useState<CommitChanges | "error">();
  const [filter, setFilter] = useState(path ?? "");
  const [attempt, retry] = useState(0);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    let active = true;
    const request = crypto.randomUUID();
    void call("gitCommitHistoryChanges", session, commit.id, request).then(
      (comparison) => {
        if (active) setResult(comparison);
      },
      () => {
        if (active) setResult("error");
      },
    );
    return () => {
      active = false;
      void call("gitCommitHistoryCancel", session, request).catch(() => {});
    };
  }, [session, commit.id, attempt]);

  return (
    <>
      <div className="flex items-start gap-2">
        <button type="button" className="shrink-0" onClick={back}>
          {tr("履歴に戻る", "Back to history")}
        </button>
        <h3
          ref={heading}
          tabIndex={-1}
          className="m-0 min-w-0 text-sm font-semibold wrap-anywhere"
        >
          {commit.subject || tr("件名なし", "No subject")}
        </h3>
      </div>
      {!result ? (
        <output>{tr("差分を読み込み中…", "Loading changes…")}</output>
      ) : result === "error" || result.kind === "missing-parent" ? (
        <div role="alert" className={editorError}>
          <code className="block wrap-anywhere">{commit.id}</code>
          {result !== "error" ? (
            <>
              {tr(
                "第一親をローカルで読めないため、差分を表示できません。",
                "The first parent is unavailable locally, so its changes can’t be shown.",
              )}
              <code className="block wrap-anywhere">{result.parent}</code>
            </>
          ) : (
            tr(
              "差分を取得できませんでした。必要な Git オブジェクトがローカルにあるか確認してください。",
              "Couldn’t load changes. Check that the required Git objects are available locally.",
            )
          )}
          <button
            type="button"
            className="mt-2 block"
            onClick={() => {
              setResult(undefined);
              retry(attempt + 1);
            }}
          >
            {tr("再試行", "Retry")}
          </button>
        </div>
      ) : (
        <>
          {compareForCherryPick && result.parentCount === 1 && (
            <button
              type="button"
              className="self-end border border-grove-line text-grove-green"
              onClick={() => compareForCherryPick(commit.id)}
            >
              {tr(
                "取り込み用に親と比較する",
                "Compare with parent to cherry-pick",
              )}
            </button>
          )}
          <GitComparisonFiles
            session={session}
            comparison={result}
            filter={filter}
            setFilter={setFilter}
            history={{ root: result.root }}
          />
        </>
      )}
    </>
  );
}
