import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorError } from "../editor/editorStyles.ts";

const branchesPerPage = 20;

type Branches = Awaited<ReturnType<typeof call<"gitContainingBranches">>>;

export function ContainingBranches({
  session,
  commit,
}: {
  session: string;
  commit: string;
}) {
  const [result, setResult] = useState<Branches | "pending" | "failed">();
  const [query, setQuery] = useState("");
  const filter = query.trim().toLowerCase();
  const activeRequest = useRef<string | undefined>(undefined);
  const searchButton = useRef<HTMLButtonElement>(null);
  const resultsId = useId();

  const cancel = useCallback(() => {
    const request = activeRequest.current;
    activeRequest.current = undefined;
    if (request)
      void call("gitCommitHistoryCancel", session, request).catch(() => {});
  }, [session]);

  useLayoutEffect(() => cancel, [cancel, commit]);

  async function search() {
    if (activeRequest.current) return;
    const request = crypto.randomUUID();
    activeRequest.current = request;
    setResult("pending");
    setQuery("");
    let branches: Branches | "failed";
    try {
      branches = await call("gitContainingBranches", session, commit, request);
    } catch {
      branches = "failed";
    }
    if (activeRequest.current !== request) return;
    activeRequest.current = undefined;
    setResult(branches);
  }

  return (
    <div className="grid min-w-0 shrink-0 gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={searchButton}
          type="button"
          className="border border-grove-line text-grove-green aria-disabled:opacity-60"
          aria-controls={result === undefined ? undefined : resultsId}
          aria-expanded={result !== undefined}
          aria-disabled={result === "pending"}
          onClick={() => void search()}
        >
          {result === undefined
            ? tr("含むブランチを調べる", "Find containing branches")
            : tr("ブランチを再検索", "Search branches again")}
        </button>
        {result !== undefined && (
          <button
            type="button"
            onClick={() => {
              cancel();
              setResult(undefined);
              searchButton.current?.focus();
            }}
          >
            {tr("ブランチの結果を閉じる", "Close branch results")}
          </button>
        )}
      </div>
      {result !== undefined && (
        <div id={resultsId}>
          {result === "pending" ? (
            <output>{tr("ブランチを検索中…", "Searching branches…")}</output>
          ) : result === "failed" ? (
            <div role="alert" className={editorError}>
              {tr(
                "ブランチを検索できませんでした。ローカルの Git オブジェクトを確認して再検索してください。",
                "Couldn’t search branches. Check the local Git objects and search again.",
              )}
            </div>
          ) : (
            <section
              aria-label={tr(
                "含むブランチの検索結果",
                "Containing branch results",
              )}
              className="grid max-h-[min(12rem,32vh)] min-w-0 auto-rows-max gap-2 overflow-auto rounded border border-grove-line p-2 text-xs wrap-anywhere"
            >
              <output className="text-grove-dim">
                {tr(
                  `手元で確認できた範囲では、このコミットを含むローカルブランチは ${result.local.length} 件、取得済みのリモート追跡ブランチは ${result.remote.length} 件です。`,
                  `Among the refs checked locally, this commit is in ${result.local.length} local and ${result.remote.length} remote-tracking branches.`,
                )}
              </output>
              {result.shallow && (
                <p className="m-0 text-grove-dim">
                  {tr(
                    "浅いクローンのため、手元にない履歴を経由してこのコミットにたどれるブランチは確認できません。",
                    "This is a shallow clone. Branches that reach this commit through missing history may be absent.",
                  )}
                </p>
              )}
              {(result.local.length > branchesPerPage ||
                result.remote.length > branchesPerPage) && (
                <label className="flex min-w-0 flex-wrap items-center gap-x-2">
                  {tr("ブランチ名で絞り込む", "Filter by branch name")}
                  <input
                    className="m-0 min-w-0 flex-1"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
              )}
              <div
                key={filter}
                className="grid min-w-0 items-start gap-2 sm:grid-cols-2"
              >
                <BranchGroup
                  label={tr("ローカルブランチ", "Local branches")}
                  branches={result.local}
                  filter={filter}
                />
                <BranchGroup
                  label={tr("リモート追跡ブランチ", "Remote-tracking branches")}
                  branches={result.remote}
                  filter={filter}
                />
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function BranchGroup({
  label,
  branches,
  filter,
}: {
  label: string;
  branches: string[];
  filter: string;
}) {
  const [page, setPage] = useState(0);
  const matches = filter
    ? branches.filter((branch) => branch.toLowerCase().includes(filter))
    : branches;
  const first = page * branchesPerPage;
  const end = Math.min(first + branchesPerPage, matches.length);
  const shown = matches.slice(first, end);

  return (
    <div className="min-w-0">
      <h4 className="m-0 text-xs font-semibold">{label}</h4>
      {matches.length > branchesPerPage && (
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            className="border border-grove-line px-1 py-0 aria-disabled:opacity-60"
            aria-label={tr(
              `前のページ（${label}）`,
              `Previous page (${label})`,
            )}
            aria-disabled={first === 0}
            onClick={() => {
              if (first > 0) setPage(page - 1);
            }}
          >
            {tr("前へ", "Previous")}
          </button>
          <button
            type="button"
            className="border border-grove-line px-1 py-0 aria-disabled:opacity-60"
            aria-label={tr(`次のページ（${label}）`, `Next page (${label})`)}
            aria-disabled={end === matches.length}
            onClick={() => {
              if (end < matches.length) setPage(page + 1);
            }}
          >
            {tr("次へ", "Next")}
          </button>
          <output className="text-grove-dim">
            {tr(
              `${matches.length} 件中 ${first + 1}〜${end} 件`,
              `${first + 1}–${end} of ${matches.length}`,
            )}
          </output>
        </div>
      )}
      {shown.length ? (
        <ul aria-label={label} className="m-0 list-none p-0">
          {shown.map((branch) => (
            <li key={branch} className="wrap-anywhere">
              <code>{branch}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-grove-dim">
          {tr("該当するブランチはありません。", "No matching branches.")}
        </p>
      )}
    </div>
  );
}
