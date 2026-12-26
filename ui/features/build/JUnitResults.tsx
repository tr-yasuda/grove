import { useState } from "react";
import { tr } from "../../shared/ja.ts";
import type { JUnitStatus, JUnitTest } from "./junit.ts";

const TESTS_PER_PAGE = 30;
const standardStatuses = [
  "passed",
  "failed",
  "error",
  "skipped",
  "flaky",
] as const;
const statusLabels = {
  passed: tr("成功", "Passed"),
  failed: tr("失敗", "Failed"),
  error: tr("エラー", "Errors"),
  skipped: tr("スキップ", "Skipped"),
  flaky: tr("再試行で成功", "Passed on retry"),
  todo: "TODO",
  notRun: tr("未実行", "Not run"),
};

const detailLabels = {
  failure: tr("失敗", "Failure"),
  error: tr("エラー", "Error"),
  skipped: tr("スキップ", "Skipped"),
  flakyFailure: tr("以前の試行で失敗", "Failure in an earlier attempt"),
  flakyError: tr("以前の試行でエラー", "Error in an earlier attempt"),
  rerunFailure: tr("再試行での失敗", "Failure on retry"),
  rerunError: tr("再試行でのエラー", "Error on retry"),
};

function JUnitCase({ test }: { test: JUnitTest }) {
  const label = (
    <>
      <bdi>{test.name || tr("名前のないテスト", "Unnamed test")}</bdi>
      <span className="ml-2 whitespace-nowrap text-xs text-grove-dim">
        {test.status === "error"
          ? detailLabels.error
          : statusLabels[test.status]}
      </span>
      {test.className && (
        <bdi className="block text-xs text-grove-dim">{test.className}</bdi>
      )}
    </>
  );

  if (!test.details.length) return <div className="py-2">{label}</div>;
  return (
    <details>
      <summary className="cursor-pointer py-2">{label}</summary>
      <ul className="m-0 list-none p-0">
        {test.details.map(({ kind, type, message, trace }, index) => (
          <li key={index} className="mb-2 rounded border border-grove-line p-2">
            <small className="text-grove-dim">
              {detailLabels[kind]}
              {type && (
                <>
                  {" "}
                  · <bdi>{type}</bdi>
                </>
              )}
            </small>
            {message && <div className="whitespace-pre-wrap">{message}</div>}
            {trace && (
              <section
                aria-label={tr("スタックトレース", "Stack trace")}
                className="mt-1 max-h-48 overflow-auto"
              >
                <pre className="m-0 whitespace-pre-wrap wrap-anywhere text-xs">
                  {trace}
                </pre>
              </section>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function JUnitResults({ tests }: { tests: JUnitTest[] }) {
  const [query, setQuery] = useState("");
  const [failedOnly, setFailedOnly] = useState(false);
  const [page, setPage] = useState(0);

  if (!tests.length)
    return (
      <output className="mt-2 block text-grove-dim">
        {tr("XML にテストケースがありません。", "No test cases in the XML.")}
      </output>
    );

  const totals: Record<JUnitStatus, number> = {
    passed: 0,
    failed: 0,
    error: 0,
    skipped: 0,
    flaky: 0,
    todo: 0,
    notRun: 0,
  };
  for (const { status } of tests) totals[status]++;
  const statuses: JUnitStatus[] = [...standardStatuses];
  if (totals.todo) statuses.push("todo");
  if (totals.notRun) statuses.push("notRun");
  const nameQuery = query.trim().toLowerCase();
  const matching = tests
    .map((test, index) => ({ test, index }))
    .filter(({ test }) => {
      if (failedOnly && test.status !== "failed" && test.status !== "error")
        return false;
      return (
        test.name.toLowerCase().includes(nameQuery) ||
        test.className.toLowerCase().includes(nameQuery)
      );
    });
  const pageCount = Math.ceil(matching.length / TESTS_PER_PAGE);
  const visible = matching.slice(
    page * TESTS_PER_PAGE,
    (page + 1) * TESTS_PER_PAGE,
  );

  return (
    <section
      className="mt-3 text-sm"
      aria-label={tr("XML のテスト結果", "XML test results")}
    >
      <p className="mt-0 mb-2">
        {tr(
          "作業ツリーに保存された結果です。実行時のソース版は未確認です。",
          "Results from an XML file in the worktree. Source version unverified.",
        )}
      </p>
      <ul
        className="mt-0 mb-2 flex list-none flex-wrap gap-1.5 p-0"
        aria-label={tr("テスト件数", "Test counts")}
      >
        {statuses.map((status) => (
          <li
            className="rounded border border-grove-line px-2 py-0.5 text-xs"
            key={status}
          >
            {statusLabels[status]} {totals[status]}
          </li>
        ))}
      </ul>
      <label>
        {tr("テスト名やクラス名で絞り込む", "Filter by test or class name")}
        <input
          value={query}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
          }}
        />
      </label>
      <button
        type="button"
        className={`border border-grove-line ${failedOnly ? "selected" : ""}`}
        aria-pressed={failedOnly}
        onClick={() => {
          setFailedOnly(!failedOnly);
          setPage(0);
        }}
      >
        {tr("失敗とエラーのみ", "Failures and errors only")}
      </button>
      <output className="mt-2 block text-xs text-grove-dim">
        {matching.length
          ? tr(
              `${matching.length} 件`,
              `${matching.length} ${matching.length === 1 ? "test" : "tests"}`,
            )
          : tr("一致するテストがありません。", "No matching tests.")}
      </output>
      <ul className="mt-1 list-none p-0 wrap-anywhere">
        {visible.map(({ test, index }) => (
          <li key={index} className="border-t border-grove-line">
            <JUnitCase test={test} />
          </li>
        ))}
      </ul>
      {pageCount > 1 && (
        <nav
          className="flex flex-wrap items-center gap-2"
          aria-label={tr("テスト結果のページ", "Test result pages")}
        >
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {tr("前のページ", "Previous page")}
          </button>
          <span aria-live="polite">
            {page + 1} / {pageCount}
          </span>
          <button
            type="button"
            disabled={page + 1 === pageCount}
            onClick={() => setPage(page + 1)}
          >
            {tr("次のページ", "Next page")}
          </button>
        </nav>
      )}
    </section>
  );
}
