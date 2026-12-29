import { useId, useMemo, useState } from "react";
import { tr } from "../../shared/ja.ts";
import {
  failedGradleMethod,
  GradleTestDebug,
  type GradleDebugReport,
} from "./GradleTestDebug.tsx";
import { JavaTraceAnalysis } from "./JavaTraceAnalysis.tsx";
import { parseJavaTrace } from "./parseJavaTrace.ts";
import type { JUnitStatus } from "./junit.ts";
import type { TestNgStatus } from "./testng.ts";
import type { XmlTestReportData } from "./parseTestReport.ts";

type ReportRow = XmlTestReportData["tests"][number];
type ReportStatus = ReportRow["status"];

const TESTS_PER_PAGE = 30;
const failureStatuses = new Set<ReportStatus>([
  "failed",
  "error",
  "toleratedFailure",
]);
const junitStatuses = [
  "passed",
  "failed",
  "error",
  "skipped",
  "flaky",
] as const;
const testNgStatuses = [
  "passed",
  "failed",
  "skipped",
  "retried",
  "toleratedFailure",
] as const;
const statusLabels = {
  passed: tr("成功", "Passed"),
  failed: tr("失敗", "Failed"),
  error: tr("エラー", "Errors"),
  skipped: tr("スキップ", "Skipped"),
  flaky: tr("再試行で成功", "Passed on retry"),
  todo: "TODO",
  notRun: tr("未実行", "Not run"),
  retried: tr("再試行前", "Retried"),
  toleratedFailure: tr("許容範囲内の失敗", "Failure within threshold"),
};

const detailLabels = {
  exception: tr("例外", "Exception"),
  failure: tr("失敗", "Failure"),
  error: tr("エラー", "Error"),
  skipped: tr("スキップ", "Skipped"),
  flakyFailure: tr("以前の試行で失敗", "Failure in an earlier attempt"),
  flakyError: tr("以前の試行でエラー", "Error in an earlier attempt"),
  rerunFailure: tr("再試行での失敗", "Failure on retry"),
  rerunError: tr("再試行でのエラー", "Error on retry"),
};

function ReportTrace({ session, trace }: { session?: string; trace: string }) {
  const panel = useId();
  const [analyzing, setAnalyzing] = useState(false);
  const analysis = useMemo(
    () => (session ? parseJavaTrace(trace) : undefined),
    [session, trace],
  );
  return (
    <div className="mt-1">
      {analysis && (analysis.frames.length > 0 || analysis.textLimited) && (
        <button
          type="button"
          aria-controls={panel}
          aria-expanded={analyzing}
          onClick={() => setAnalyzing(!analyzing)}
        >
          {tr("Java のソースを調べる", "Find Java source")}
        </button>
      )}
      <div id={panel}>
        {analyzing && session && analysis ? (
          <JavaTraceAnalysis session={session} analysis={analysis} />
        ) : (
          <section
            aria-label={tr("スタックトレース", "Stack trace")}
            className="max-h-48 overflow-auto"
          >
            <pre className="m-0 whitespace-pre-wrap wrap-anywhere text-xs">
              {trace}
            </pre>
          </section>
        )}
      </div>
    </div>
  );
}

function TestCase({
  session,
  test,
  gradle,
}: {
  session?: string;
  test: ReportRow;
  gradle?: GradleDebugReport;
}) {
  const [expanded, setExpanded] = useState(false);
  const testNg = "parameters" in test ? test : undefined;
  const gradleMethod =
    gradle && !("parameters" in test) && expanded
      ? failedGradleMethod(test, gradle.path)
      : undefined;
  const location = testNg
    ? [
        testNg.suiteName,
        testNg.contextName,
        test.className,
        testNg.instanceName,
      ]
        .filter(Boolean)
        .join(" · ")
    : test.className;
  const parameters =
    testNg?.parameters.map(({ index, value }) => ({
      index,
      text: JSON.stringify(value),
    })) ?? [];
  const label = (
    <>
      <bdi>{test.name || tr("名前のないテスト", "Unnamed test")}</bdi>
      <span className="ml-2 whitespace-nowrap text-xs text-grove-dim">
        {test.status === "error"
          ? detailLabels.error
          : statusLabels[test.status]}
      </span>
      {testNg?.configuration && (
        <span className="ml-2 text-xs text-grove-dim">
          {tr("設定メソッド", "Configuration method")}
        </span>
      )}
      {location && (
        <bdi className="block text-xs text-grove-dim">{location}</bdi>
      )}
      {parameters.length > 0 && (
        <bdi className="block truncate text-xs text-grove-dim">
          {parameters.map(({ text }) => text).join(", ")}
        </bdi>
      )}
    </>
  );

  if (!test.details.length && !parameters.length)
    return <div className="py-2">{label}</div>;
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2">{label}</summary>
      {gradle &&
        session &&
        expanded &&
        (test.status === "failed" || test.status === "error") &&
        (gradleMethod ? (
          <GradleTestDebug
            session={session}
            report={gradle}
            selection={gradleMethod}
          />
        ) : (
          <p className="mb-2 text-xs text-grove-dim">
            {tr(
              "この失敗から Java のテストメソッドと停止行を特定できません。",
              "This failure does not identify a Java test method and breakpoint.",
            )}
          </p>
        ))}

      {parameters.length > 0 && (
        <dl
          className="m-0 mb-2 rounded border border-grove-line p-2 text-xs"
          aria-label={tr("引数", "Arguments")}
        >
          {parameters.map(({ index, text }, position) => (
            <div key={position} className="flex gap-2">
              <dt className="max-w-[25%] shrink-0 truncate text-grove-dim">
                #{index}
              </dt>
              <dd className="m-0 min-w-0 whitespace-pre-wrap">
                <code>{text}</code>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {test.details.length > 0 && (
        <ul className="m-0 list-none p-0">
          {test.details.map(({ kind, type, message, trace }, index) => (
            <li
              key={index}
              className="mb-2 rounded border border-grove-line p-2"
            >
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
              {expanded && trace && (
                <ReportTrace session={session} trace={trace} />
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function Counts({
  label,
  entries,
}: {
  label: string;
  entries: [string, number][];
}) {
  return (
    <ul
      className="mt-0 mb-2 flex list-none flex-wrap gap-1.5 p-0"
      aria-label={label}
    >
      {entries.map(([label, count]) => (
        <li
          className="rounded border border-grove-line px-2 py-0.5 text-xs"
          key={label}
        >
          {label} {count}
        </li>
      ))}
    </ul>
  );
}

function TestCounts({ report }: { report: XmlTestReportData }) {
  const totals: Partial<Record<ReportStatus, number>> = {};
  const configurations: Partial<Record<TestNgStatus, number>> = {};
  for (const row of report.tests) {
    if ("configuration" in row && row.configuration) {
      configurations[row.status] = (configurations[row.status] ?? 0) + 1;
    } else {
      totals[row.status] = (totals[row.status] ?? 0) + 1;
    }
  }

  if (report.format === "junit") {
    const statuses: JUnitStatus[] = [...junitStatuses];
    if (totals.todo) statuses.push("todo");
    if (totals.notRun) statuses.push("notRun");
    return (
      <Counts
        label={tr("テスト件数", "Test counts")}
        entries={statuses.map((status) => [
          statusLabels[status],
          totals[status] ?? 0,
        ])}
      />
    );
  }

  const testLabel = tr("テスト実行記録", "Test invocations");
  const configurationLabel = tr("設定メソッド", "Configuration methods");
  const tests = testNgStatuses
    .filter((status) => status !== "toleratedFailure" || totals[status])
    .map((status): [string, number] => [
      statusLabels[status],
      totals[status] ?? 0,
    ]);
  return (
    <>
      <div className="mb-1 text-xs text-grove-dim">{testLabel}</div>
      <Counts label={testLabel} entries={tests} />
      {report.ignored > 0 && (
        <p className="mt-0 mb-2">
          {tr("対象外（集計のみ）", "Excluded (summary only)")} {report.ignored}
        </p>
      )}
      {Object.keys(configurations).length > 0 && (
        <>
          <div className="mb-1 text-xs text-grove-dim">
            {configurationLabel}
          </div>
          <Counts
            label={configurationLabel}
            entries={testNgStatuses
              .filter((status) => configurations[status])
              .map((status) => [
                statusLabels[status],
                configurations[status] ?? 0,
              ])}
          />
        </>
      )}
    </>
  );
}

export function XmlTestResults({
  session,
  report,
  gradle,
  source,
}: {
  session: string;
  report: XmlTestReportData;
  gradle?: GradleDebugReport;
  source?: "karma";
}) {
  const { tests } = report;
  const [query, setQuery] = useState("");
  const [failedOnly, setFailedOnly] = useState(false);
  const [page, setPage] = useState(0);

  if (!tests.length && !(report.format === "testng" && report.ignored))
    return (
      <output className="mt-2 block text-grove-dim">
        {tr("XML にテストケースがありません。", "No test cases in the XML.")}
      </output>
    );

  const nameQuery = query.trim().toLowerCase();
  const matching = tests
    .map((test, index) => ({ test, index }))
    .filter(({ test }) => {
      if (failedOnly && !failureStatuses.has(test.status)) return false;
      return (
        test.name.toLowerCase().includes(nameQuery) ||
        test.className.toLowerCase().includes(nameQuery) ||
        ("instanceName" in test &&
          test.instanceName.toLowerCase().includes(nameQuery))
      );
    });
  const pageCount = Math.ceil(matching.length / TESTS_PER_PAGE);
  const matchCount = matching.length;
  const [singular, plural] =
    report.format === "testng" ? ["record", "records"] : ["test", "tests"];
  const matchingLabel =
    matchCount > 0
      ? tr(
          `${matchCount} 件`,
          `${matchCount} ${matchCount === 1 ? singular : plural}`,
        )
      : tr("一致する結果がありません。", "No matching results.");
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
        {source === "karma"
          ? tr(
              "この実行の XML に記録された結果です。",
              "Results recorded in the XML from this run.",
            )
          : tr(
              "作業ツリーに保存された結果です。実行時のソース版は未確認です。",
              "Results from an XML file in the worktree. Source version unverified.",
            )}
      </p>
      {source !== "karma" && <TestCounts report={report} />}
      <label>
        {report.format === "testng"
          ? tr(
              "テスト名・クラス名・インスタンス名で絞り込む",
              "Filter by test, class, or instance name",
            )
          : tr("テスト名やクラス名で絞り込む", "Filter by test or class name")}
        <input
          className={
            source === "karma"
              ? "mt-1 block w-full rounded border border-grove-line bg-grove-dark px-2 py-1"
              : undefined
          }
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
        {matchingLabel}
      </output>
      <ul className="mt-1 list-none p-0 wrap-anywhere">
        {visible.map(({ test, index }) => (
          <li key={index} className="border-t border-grove-line">
            <TestCase
              session={source === "karma" ? undefined : session}
              test={test}
              gradle={gradle}
            />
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
