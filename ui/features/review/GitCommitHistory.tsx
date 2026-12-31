import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { CommitHistorySearch } from "../../../src/modules/git/commitHistory.ts";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { english, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { editorError } from "../editor/editorStyles.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { ContainingBranches } from "./ContainingBranches.tsx";
import { GitComparisonFiles } from "./GitComparisonFiles.tsx";
import {
  RevisionChoice,
  revisionSelection,
  type RefChoice,
} from "./GitRevisionChoice.tsx";
import { authorDayFormatter, inAuthorDateRange } from "./historyDates.ts";
import { useCommitHistorySearch } from "./useCommitHistorySearch.ts";

export const commitHistoryTitle = tr("コミット履歴", "Commit history");
const commitDate = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
});
const timeZone = commitDate.resolvedOptions().timeZone;
const authorDay = authorDayFormatter(timeZone);

function dateRange({ from, through }: { from: string; through: string }) {
  return (from || "…") + " – " + (through || "…");
}

const shortIdLength = 12;
type History = Awaited<ReturnType<typeof call<"gitCommitHistory">>>;
type Commit = History["commits"][number];
export type LoadedHistoryStart = { selection: string; fallbackFrom?: string };
const sessionHeadChoice = { value: "HEAD", oid: "" };
type CommitChanges = Awaited<
  ReturnType<typeof call<"gitCommitHistoryChanges">>
>;
type CodeSearch = NonNullable<CommitHistorySearch["code"]>;
const maxCodeSearchCodeUnits = 256;
const codeModes = {
  lines: tr("追加・削除行に含まれる", "Appears in added or removed lines"),
  count: tr(
    "ファイルごとの出現数が変わる",
    "Occurrence count changes in a file",
  ),
};
const searchIssues = {
  changed: tr(
    "検索中に履歴が変わりました。履歴全体を検索し直してください。",
    "History changed during the search. Search the full history again.",
  ),
  failed: tr(
    "履歴を検索できませんでした。ローカルの Git オブジェクトを確認し、再試行してください。",
    "Couldn’t search history. Check the local Git objects and try again.",
  ),
  "code-failed": tr(
    "コードを検索できませんでした。検索時間の上限に達したか、必要な Git オブジェクトがローカルにない可能性があります。起点やローカルの履歴を確認して再試行してください。",
    "Couldn’t search code. The search may have timed out or required Git objects may be missing locally. Check the starting point and local history, then retry.",
  ),
};

function keepCompositionInInput(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Enter" && isCompositionKey(event.nativeEvent))
    event.preventDefault();
}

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
  const [query, setQuery] = useState("");
  const [author, setAuthor] = useState("");
  const [codeExpanded, setCodeExpanded] = useState(false);
  const codeFields = useRef<HTMLDivElement>(null);
  const [codeText, setCodeText] = useState("");
  const [codeMode, setCodeMode] = useState<CodeSearch["mode"]>("lines");
  const [from, setFrom] = useState("");
  const [through, setThrough] = useState("");
  const dateFields = useRef<HTMLFieldSetElement>(null);
  const [incompleteDate, setIncompleteDate] = useState(false);
  // Chromium では日付の一部だけを入力しても値は空のままで、input が発火しないことがある。
  function checkDates() {
    setIncompleteDate(!!dateFields.current?.querySelector("input:invalid"));
  }
  const invalidPeriod = incompleteDate || (!!through && from > through);
  const invalidCode =
    path === null &&
    (codeText.length > maxCodeSearchCodeUnits ||
      /[\r\n]/u.test(codeText) ||
      codeText.includes("\0") ||
      /\p{Surrogate}/u.test(codeText));
  const invalidSearch = invalidPeriod || invalidCode;
  const dates = from || through ? { from, through, timeZone } : undefined;
  const searchButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const { results, pending, issue, search, stop, reset } =
    useCommitHistorySearch(session, {
      beforeFinishing() {
        if (stopButton.current === document.activeElement)
          searchButton.current?.focus();
      },
      onFirstPage(criteria) {
        if (!criteria.code) return;
        if (codeFields.current?.contains(document.activeElement))
          searchButton.current?.focus();
        setCodeExpanded(false);
      },
    });
  const commitList = useRef<HTMLUListElement>(null);
  const focusNextPage = useRef(false);
  const [selected, select] = useState<{ commit: Commit; code?: CodeSearch }>();
  const lastCommit = useRef<string | undefined>(undefined);
  const searchId = useId();
  const codeFieldsId = useId();
  const codeHintId = searchId + "code-hint";
  const loaded = history !== "error" ? history : undefined;
  const appliedCode = results?.criteria.code;
  const draftCode: CodeSearch | undefined =
    path === null && codeText ? { text: codeText, mode: codeMode } : undefined;
  const unappliedCode =
    draftCode?.text !== appliedCode?.text ||
    draftCode?.mode !== appliedCode?.mode;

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
    reset();
  }, [session, path, loaded, startingPoint, reset]);

  useLayoutEffect(() => {
    if (commitList.current) commitList.current.scrollTop = 0;
  }, [results?.criteria]);

  useLayoutEffect(() => {
    if (!focusNextPage.current || !results?.firstAdded) return;
    focusNextPage.current = false;
    document.getElementById(searchId + results.firstAdded)?.focus();
  }, [results, searchId]);

  useLayoutEffect(() => {
    if (!focusNextPage.current || issue !== "changed") return;
    focusNextPage.current = false;
    searchButton.current?.focus();
  }, [issue]);

  useLayoutEffect(() => {
    if (selected || !lastCommit.current) return;
    const button = document.getElementById(searchId + lastCommit.current);
    (button ?? document.getElementById(searchId))?.focus();
  }, [selected, searchId]);

  const selection = revisionSelection(choice);
  const words = query.toLowerCase().trim().split(/\s+/);
  const authorTerm = author.toLowerCase().trim();
  const matches =
    results?.commits ??
    loaded?.commits.filter(({ id, author, authorEmail, subject, date }) => {
      if (
        invalidPeriod ||
        (dates && !inAuthorDateRange(date, authorDay, from, through))
      )
        return false;
      const searchable = [id, author, subject].join(" ").toLowerCase();
      return (
        words.every((word) => searchable.includes(word)) &&
        (!authorTerm ||
          author.toLowerCase().includes(authorTerm) ||
          authorEmail.toLowerCase().includes(authorTerm))
      );
    });
  const shallow = results?.shallow ?? loaded?.shallow;
  const limited = !results && loaded?.limited;

  return (
    <Modal title={commitHistoryTitle} close={close}>
      <section className="dialog relative flex h-[min(690px,87vh)] w-[min(940px,94vw)] flex-col gap-2 overflow-y-auto p-3 sm:p-4">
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
        {selected ? (
          <SelectedCommit
            key={selected.commit.id}
            session={session}
            commit={selected.commit}
            code={selected.code}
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
                reset();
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
                {(limited || shallow || path) && (
                  <div className="text-xs text-grove-dim">
                    {limited && (
                      <div>
                        {tr(
                          `直近の ${loaded.commits.length} 件を表示しています。以前のコミットは履歴全体から検索できます。`,
                          `Showing the latest ${loaded.commits.length} commits. Search the full history to find older commits.`,
                        )}
                      </div>
                    )}
                    {shallow && (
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
                <form
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (invalidSearch) return;
                    void search({
                      dates,
                      tip: loaded.tip,
                      path,
                      query: query.trim(),
                      author: author.trim(),
                      ...(draftCode ? { code: draftCode } : {}),
                    });
                  }}
                >
                  <fieldset
                    ref={dateFields}
                    className="m-0 grid min-w-0 grid-cols-2 gap-x-2 border-0 max-[440px]:[&_label]:flex-col max-[440px]:[&_label]:items-stretch p-0 sm:col-span-2"
                  >
                    <legend className="text-xs text-grove-dim">
                      {tr(
                        "著者日時（現地時間・両日を含む）",
                        "Author date (local time, inclusive)",
                      )}
                      {dates && !invalidPeriod && (
                        <span className="ml-2 inline-block">
                          {dateRange(dates)}
                        </span>
                      )}
                    </legend>
                    <label className="flex min-w-0 flex-wrap items-center gap-x-2">
                      {tr("開始日", "From")}
                      <input
                        className="m-0 min-w-[8.5rem] flex-1 scheme-dark"
                        type="date"
                        onKeyUp={checkDates}
                        onBlur={checkDates}
                        onInput={checkDates}
                        onInvalid={checkDates}
                        max="9999-12-31"
                        value={from}
                        onChange={(event) => setFrom(event.target.value)}
                      />
                    </label>
                    <label className="flex min-w-0 flex-wrap items-center gap-x-2">
                      {tr("終了日", "Through")}
                      <input
                        className="m-0 min-w-[8.5rem] flex-1 scheme-dark"
                        type="date"
                        onKeyUp={checkDates}
                        onBlur={checkDates}
                        onInput={checkDates}
                        onInvalid={checkDates}
                        max="9999-12-31"
                        value={through}
                        onChange={(event) => setThrough(event.target.value)}
                      />
                    </label>
                    {invalidPeriod && (
                      <div role="alert" className={editorError + " col-span-2"}>
                        {incompleteDate
                          ? tr(
                              "日付を最後まで入力するか、空欄にしてください。",
                              "Complete the date or clear the field.",
                            )
                          : tr(
                              "終了日は開始日以降にしてください。",
                              "The end date must be on or after the start date.",
                            )}
                      </div>
                    )}
                  </fieldset>
                  <label className="grid min-w-0 gap-1">
                    <span>
                      {results
                        ? tr("コミットを検索", "Search commits")
                        : tr(
                            "表示中のコミットを検索",
                            "Search displayed commits",
                          )}
                    </span>
                    <input
                      id={searchId}
                      className="m-0 min-w-0"
                      value={query}
                      onKeyDown={keepCompositionInInput}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                  <label className="grid min-w-0 gap-1">
                    <span>
                      {tr(
                        "著者名またはメールで絞り込む",
                        "Filter by author name or email",
                      )}
                    </span>
                    <input
                      className="m-0 min-w-0"
                      value={author}
                      onKeyDown={keepCompositionInInput}
                      onChange={(event) => setAuthor(event.target.value)}
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                    {path === null && (
                      <button
                        className="border border-grove-line"
                        type="button"
                        aria-expanded={codeExpanded}
                        aria-controls={codeFieldsId}
                        onClick={() => setCodeExpanded(!codeExpanded)}
                      >
                        {codeExpanded ? (
                          <ChevronDown aria-hidden />
                        ) : (
                          <ChevronRight aria-hidden />
                        )}
                        {tr("コードの変更を検索", "Search code changes")}
                      </button>
                    )}
                    {path === null && (
                      <div
                        id={codeFieldsId}
                        ref={codeFields}
                        hidden={!codeExpanded}
                        className={
                          codeExpanded
                            ? "grid w-full min-w-0 grid-cols-1 gap-2 sm:grid-cols-2"
                            : undefined
                        }
                      >
                        <label className="grid min-w-0 gap-1">
                          <span>{tr("コードの文字列", "Code text")}</span>
                          <textarea
                            className="m-0 min-w-0 resize-none rounded border border-grove-line bg-grove-dark p-1.5 font-mono"
                            rows={1}
                            wrap="off"
                            value={codeText}
                            aria-describedby={codeHintId}
                            aria-invalid={invalidCode}
                            spellCheck={false}
                            autoComplete="off"
                            onKeyDown={(event) => {
                              if (
                                event.key !== "Enter" ||
                                isCompositionKey(event.nativeEvent)
                              )
                                return;
                              event.preventDefault();
                              event.currentTarget.form?.requestSubmit();
                            }}
                            onChange={(event) =>
                              setCodeText(event.target.value)
                            }
                          />
                        </label>
                        <label className="grid min-w-0 gap-1">
                          <span>{tr("一致条件", "Match condition")}</span>
                          <select
                            className="w-full max-w-full min-w-0 rounded border border-grove-line bg-grove-dark p-1.5"
                            value={codeMode}
                            onChange={(event) =>
                              setCodeMode(
                                event.target.value === "count"
                                  ? "count"
                                  : "lines",
                              )
                            }
                          >
                            <option value="lines">{codeModes.lines}</option>
                            <option value="count">{codeModes.count}</option>
                          </select>
                        </label>
                        {!invalidCode && (
                          <div
                            id={codeHintId}
                            className="text-xs text-grove-dim sm:col-span-2"
                          >
                            {tr(
                              "大文字と小文字、空白を区別します。マージの変更は第一親と比較します。",
                              "Text matching is case-sensitive and preserves whitespace. Merge commits are compared with their first parent.",
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {invalidCode && (
                      <div
                        id={codeHintId}
                        role="alert"
                        className={editorError + " w-full"}
                      >
                        {tr(
                          `コードの文字列は1行で、${maxCodeSearchCodeUnits} UTF-16 単位以内にしてください。NUL は使えません。`,
                          `Enter a single line of up to ${maxCodeSearchCodeUnits} UTF-16 code units without NUL.`,
                        )}
                      </div>
                    )}
                    <button
                      ref={searchButton}
                      type="submit"
                      className="border border-grove-line text-grove-green aria-disabled:opacity-60"
                      aria-disabled={pending || invalidSearch}
                    >
                      {tr("履歴全体を検索", "Search full history")}
                    </button>
                    {pending && (
                      <button
                        ref={stopButton}
                        type="button"
                        onClick={() => {
                          stop();
                          searchButton.current?.focus();
                        }}
                      >
                        {tr("検索を中止", "Stop search")}
                      </button>
                    )}
                    {results && (
                      <button
                        type="button"
                        onClick={() => {
                          reset();
                          document.getElementById(searchId)?.focus();
                        }}
                      >
                        {tr("直近の履歴に戻る", "Back to recent history")}
                      </button>
                    )}
                    {path === null &&
                      !codeExpanded &&
                      unappliedCode &&
                      !invalidCode && (
                        <div className="w-full text-xs text-grove-dim">
                          {draftCode
                            ? tr(
                                "入力したコード条件は次の検索に適用します。",
                                "The next search will use the code condition you entered.",
                              )
                            : tr(
                                "次の検索ではコードで絞り込みません。",
                                "The next search won’t filter by code.",
                              )}
                        </div>
                      )}
                  </div>
                </form>
                {pending && (
                  <output>{tr("履歴を検索中…", "Searching history…")}</output>
                )}
                {issue && (
                  <div role="alert" className={editorError}>
                    {searchIssues[issue]}
                  </div>
                )}
                {results && (
                  <output className="min-w-0 text-xs text-grove-dim">
                    <span className="block">
                      {results.commits.length
                        ? tr(
                            `検索結果 ${results.commits.length} 件を表示しています。`,
                            results.commits.length === 1
                              ? "Showing 1 matching commit."
                              : `Showing ${results.commits.length} matching commits.`,
                          )
                        : tr(
                            "ローカルの履歴に検索条件に一致するコミットはありません。",
                            "No commits in the local history match the search.",
                          )}
                    </span>
                    {results.criteria.dates && (
                      <span className="block">
                        {tr("著者日時", "Author date")}{" "}
                        {dateRange(results.criteria.dates)}
                      </span>
                    )}
                    {appliedCode && (
                      <span className="block">
                        {tr("適用したコード検索", "Applied code search")}{" "}
                        {codeModes[appliedCode.mode]}{" "}
                        <code className="whitespace-pre-wrap wrap-anywhere">
                          {appliedCode.text}
                        </code>
                      </span>
                    )}
                    {appliedCode && results.shallow && (
                      <span className="block">
                        {tr(
                          "浅い履歴の境界にあるコミットは、コード検索の対象外です。",
                          "Commits at the shallow history boundary are excluded from code search.",
                        )}
                      </span>
                    )}
                    {(results.criteria.query || results.criteria.author) && (
                      <span className="flex min-w-0 gap-x-2">
                        {results.criteria.query && (
                          <span
                            className="min-w-0 flex-1 truncate"
                            title={results.criteria.query}
                          >
                            {tr("キーワード", "Keywords")}{" "}
                            <code>{results.criteria.query}</code>
                          </span>
                        )}
                        {results.criteria.author && (
                          <span
                            className="min-w-0 flex-1 truncate"
                            title={results.criteria.author}
                          >
                            {tr("著者", "Author")}{" "}
                            <code>{results.criteria.author}</code>
                          </span>
                        )}
                      </span>
                    )}
                  </output>
                )}
                {matches?.length ? (
                  <ul
                    ref={commitList}
                    className="m-0 min-h-24 flex-1 divide-y divide-grove-line overflow-auto rounded border border-grove-line p-0"
                  >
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
                              stop();
                              lastCommit.current = entry.id;
                              select({ commit: entry, code: appliedCode });
                            }}
                          >
                            <span className="block wrap-anywhere">
                              {entry.subject || tr("件名なし", "No subject")}
                            </span>
                            <span className="flex flex-wrap gap-x-2 text-xs text-grove-dim">
                              <code title={entry.id}>
                                {entry.id.slice(0, shortIdLength)}
                              </code>
                              <span className="wrap-anywhere">
                                {entry.author}
                              </span>
                              {entry.authorEmail && (
                                <span className="wrap-anywhere">
                                  {entry.authorEmail}
                                </span>
                              )}
                              <time dateTime={entry.date}>{date}</time>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : !results && !invalidPeriod ? (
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
                ) : null}
                {results?.next && (
                  <button
                    type="button"
                    className="self-start aria-disabled:opacity-60"
                    aria-disabled={pending}
                    onBlur={() => {
                      focusNextPage.current = false;
                    }}
                    onClick={(event) => {
                      if (pending) return;
                      focusNextPage.current =
                        document.activeElement === event.currentTarget;
                      void search(results.criteria, results.next);
                    }}
                  >
                    {tr("次の150件を表示", "Show the next 150 commits")}
                  </button>
                )}
              </>
            )}
          </>
        )}
      </section>
    </Modal>
  );
}

function codeMatchingFiles(
  comparison: Extract<CommitChanges, { kind: "comparison" }>,
) {
  const matchingPaths = new Set(comparison.matchingPaths);
  const matchingUnsupportedLabels = new Set(
    comparison.matchingUnsupportedLabels,
  );
  return comparison.files.filter(
    ({ path, unsupportedLabel }) =>
      matchingPaths.has(path) ||
      (unsupportedLabel !== undefined &&
        matchingUnsupportedLabels.has(unsupportedLabel)),
  );
}

export function SelectedCommit({
  lineParent,
  backLabel,
  session,
  commit,
  code,
  path,
  compareForCherryPick,
  back,
}: {
  session: string;
  commit: Pick<Commit, "id" | "subject">;
  lineParent?: string;
  backLabel?: string;
  code?: CodeSearch;
  path: string | null;
  compareForCherryPick?: (commit: string) => void;
  back: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [result, setResult] = useState<CommitChanges | "error">();
  const [filter, setFilter] = useState(path ?? "");
  const [onlyMatching, setOnlyMatching] = useState(true);
  const [attempt, retry] = useState(0);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    let active = true;
    const request = crypto.randomUUID();
    const changes = lineParent
      ? call("gitLineAuthorChanges", session, commit.id, lineParent, request)
      : code
        ? call("gitCommitHistoryChanges", session, commit.id, request, code)
        : call("gitCommitHistoryChanges", session, commit.id, request);
    void changes.then(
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
  }, [session, commit.id, code, lineParent, attempt]);
  const matchingFiles =
    code && result && result !== "error" && result.kind === "comparison"
      ? codeMatchingFiles(result)
      : undefined;

  return (
    <>
      <div className="flex items-start gap-2">
        <button type="button" className="shrink-0" onClick={back}>
          {backLabel ?? tr("履歴に戻る", "Back to history")}
        </button>
        <h3
          ref={heading}
          tabIndex={-1}
          className="m-0 min-w-0 text-sm font-semibold wrap-anywhere"
        >
          {commit.subject || tr("件名なし", "No subject")}
        </h3>
      </div>
      <ContainingBranches
        key={`${session}:${commit.id}`}
        session={session}
        commit={commit.id}
      />
      {!result ? (
        <output>{tr("差分を読み込み中…", "Loading changes…")}</output>
      ) : result === "error" || result.kind === "missing-parent" ? (
        <div role="alert" className={editorError}>
          <code className="block wrap-anywhere">{commit.id}</code>
          {result !== "error" ? (
            <>
              {lineParent
                ? tr(
                    "行の変更前の親コミットをローカルで読めません。",
                    "The parent for this line is unavailable locally.",
                  )
                : tr(
                    "第一親をローカルで読めないため、差分を表示できません。",
                    "The first parent is unavailable locally, so its changes can’t be shown.",
                  )}
              <code className="block wrap-anywhere">{result.parent}</code>
            </>
          ) : code ? (
            tr(
              "差分を取得できませんでした。処理時間の上限に達したか、必要な Git オブジェクトがローカルにない可能性があります。",
              "Couldn’t load changes. The comparison may have timed out or required Git objects may be missing locally.",
            )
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
          {code && (
            <label className="flex items-center gap-2">
              <input
                className="!m-0 !w-auto shrink-0 accent-[#74cba8]"
                type="checkbox"
                checked={onlyMatching}
                onChange={(event) => setOnlyMatching(event.target.checked)}
              />
              {tr(
                "コード検索に一致したファイルのみ",
                "Only files matching the code search",
              )}
            </label>
          )}
          {onlyMatching && matchingFiles?.length === 0 ? (
            <output>
              {tr(
                "コード検索に一致したファイルを再確認できませんでした。「コード検索に一致したファイルのみ」を外すと、すべての変更を表示できます。",
                "Couldn’t confirm which files matched the code search. Clear ‘Only files matching the code search’ to see all changes.",
              )}
            </output>
          ) : (
            <GitComparisonFiles
              session={session}
              comparison={
                onlyMatching && matchingFiles
                  ? { ...result, files: matchingFiles }
                  : result
              }
              filter={filter}
              setFilter={setFilter}
              baseLabel={
                lineParent
                  ? tr("行の変更前の親", "Parent before this change")
                  : undefined
              }
              history={lineParent ? undefined : { root: result.root }}
            />
          )}
        </>
      )}
    </>
  );
}
