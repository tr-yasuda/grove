import { Fragment, useId, useRef } from "react";
import type { GradleDependencyOutput } from "../../../src/modules/build/gradleDependencyOutput.ts";
import { tr } from "../../shared/ja.ts";

export function GradleDependencyReport({
  report,
}: {
  report: GradleDependencyOutput;
}) {
  const outputViewport = useRef<HTMLElement>(null);
  const reportId = useId();
  const insight = !!report.query.dependency;
  const task = insight ? "dependencyInsight" : "dependencies";
  const taskHeading = new RegExp(
    `^> Task [^\\r\\n]*:${task}(?:\\r?\\n)+`,
    "mu",
  ).exec(report.stdout);
  const reportStart = taskHeading
    ? taskHeading.index + taskHeading[0].length
    : 0;
  const startupOutput = report.stdout.slice(0, reportStart);
  const reportOutput = report.stdout.slice(reportStart);
  const destinations = [
    {
      line: /^[ \t]*Selection reasons:[ \t]*\r?$/mu.exec(reportOutput),
      id: `${reportId}-reasons`,
      label: tr("採用理由へ移動", "Go to selection reasons"),
    },
    {
      line: /^(?:[ |]*[+\\]--- |project |[^\s:]+:[^\s:]+)[^\r\n]* FAILED(?: \([c*]\))?[ \t]*\r?$/mu.exec(
        reportOutput,
      ),
      id: `${reportId}-failed`,
      keyword: "FAILED",
      label: tr("解決失敗へ移動", "Go to failed dependency"),
    },
  ]
    .flatMap(({ line, id, keyword, label }) =>
      line
        ? [
            {
              text: line[0],
              keywordStart: keyword ? line[0].lastIndexOf(keyword) : 0,
              start: line.index,
              end: line.index + line[0].length,
              id,
              label,
            },
          ]
        : [],
    )
    .sort((first, second) => first.start - second.start);

  function jumpToLine(id: string) {
    const viewport = outputViewport.current;
    const line = document.getElementById(id);
    if (!line || !viewport) return;
    viewport.scrollTop +=
      line.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.scrollLeft = 0;
    viewport.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // A dependency row can be wider than the viewport even after focusing it.
    line.querySelector("[data-gradle-report-keyword]")?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
    line.focus({ preventScroll: true });
  }

  const title = insight
    ? tr("Gradle の依存関係の調査", "Gradle dependency insight")
    : tr("Gradle の依存関係ツリー", "Gradle dependency tree");
  return (
    <section aria-label={title}>
      {report.resolutionFailed && (
        <p className="failed">
          {tr(
            "Gradle は依存関係の解決に失敗した項目を報告しました。",
            "Gradle reported unresolved dependencies.",
          )}
        </p>
      )}
      <details open>
        <summary>{title}</summary>
        <small>
          {insight
            ? tr(
                "Selection reasons がある場合は採用の理由を読めます。その下に依存元までの経路が表示されます。",
                "When shown, Selection reasons explains the selected version. The report shows paths to dependents.",
              )
            : tr(
                "矢印は採用版や置換先を示します。(*) は表示済みの枝の省略、(c) はバージョンの制約、(n) は解決できない項目、FAILED は依存関係の解決失敗を示します。",
                "An arrow points to the selected version or replacement. (*) marks a repeated branch, (c) a constraint, (n) an item that cannot be resolved, and FAILED a dependency resolution failure.",
              )}
        </small>
        {destinations.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {destinations.map(({ label, id }) => (
              <button key={label} type="button" onClick={() => jumpToLine(id)}>
                {label}
              </button>
            ))}
          </div>
        )}
        {reportOutput && (
          <section
            ref={outputViewport}
            aria-label={tr("標準出力", "Standard output")}
            className="max-h-60 max-w-full overflow-auto"
          >
            <pre className="whitespace-pre">
              {destinations.map(({ start, text, id, keywordStart }, index) => (
                <Fragment key={start}>
                  {reportOutput.slice(destinations[index - 1]?.end ?? 0, start)}
                  <span
                    id={id}
                    tabIndex={-1}
                    className="focus:bg-grove-sel focus:outline-none"
                  >
                    {text.slice(0, keywordStart)}
                    <span data-gradle-report-keyword>
                      {text.slice(keywordStart)}
                    </span>
                  </span>
                </Fragment>
              ))}
              {reportOutput.slice(destinations.at(-1)?.end ?? 0)}
            </pre>
          </section>
        )}
        {report.stdoutTruncated && (
          <p>
            {tr(
              "表示上限を超えたため、標準出力の末尾を省略しました。Configuration や依存関係を指定すると出力を絞れます。",
              "The end of standard output was omitted. Specify a configuration or dependency for a smaller report.",
            )}
          </p>
        )}
        {startupOutput && (
          <details>
            <summary>
              {tr("Gradle の起動出力", "Gradle startup output")}
            </summary>
            <pre className="max-h-60 max-w-full overflow-auto whitespace-pre">
              {startupOutput}
            </pre>
          </details>
        )}
        {report.stderr && (
          <>
            <small>{tr("標準エラー", "Standard error")}</small>
            <section
              aria-label={tr("標準エラー", "Standard error")}
              className="max-h-60 max-w-full overflow-auto"
            >
              <pre className="whitespace-pre">{report.stderr}</pre>
            </section>
          </>
        )}
        {report.stderrTruncated && (
          <p>
            {tr(
              "表示上限を超えたため、標準エラーの先頭を省略しました。",
              "The start of standard error was omitted.",
            )}
          </p>
        )}
      </details>
    </section>
  );
}
