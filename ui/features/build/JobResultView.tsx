import { useState } from "react";
import type { JobResult } from "../../../src/modules/build/jobResult.ts";
import { ja, tr } from "../../shared/ja.ts";
import { jobRevision } from "./jobRevision.ts";
import { SourceLine } from "./SourceLine.tsx";
import { TestFailureList } from "./TestFailureList.tsx";
import { GradleDependencyReport } from "./GradleDependencyReport.tsx";
import { MavenDependencyReport } from "./MavenDependencyReport.tsx";
import { KarmaTaskResult, type KarmaDetails } from "./KarmaTaskResult.tsx";

const SHORT_REVISION_LENGTH = 8;

export function JobResultView({
  result,
  session,
  observed,
  karmaDetails,
}: {
  result: JobResult;
  session: string;
  observed?: string;
  karmaDetails?: KarmaDetails;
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
        {ja(state)} · {result.modulePath && `${result.modulePath} · `}
        {command}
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
      {result.karma && (
        <KarmaTaskResult
          result={result.karma}
          session={session}
          details={karmaDetails}
        />
      )}
      {result.gradleDependencies && (
        <GradleDependencyReport report={result.gradleDependencies} />
      )}
      {result.mavenDependencies && (
        <MavenDependencyReport
          key={JSON.stringify([session, revision, result.modulePath])}
          report={result.mavenDependencies}
          state={state}
          session={session}
          revision={revision}
          modulePath={result.modulePath}
        />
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
      {result.testFailures &&
        (state !== "completed" || result.testFailures.total !== 0) && (
          <TestFailureList
            session={session}
            revision={revision}
            evidence={result.testFailures}
            testRunId={result.testRunId}
            interrupted={state === "interrupted"}
          />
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
