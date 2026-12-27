import { Fragment } from "react";
import type { ImpactReport } from "../../../src/modules/impact/api.ts";
import { tr } from "../../shared/ja.ts";

type CycleReport = ImpactReport["cycles"];
const SHORT_REVISION_LENGTH = 8;

function CycleChanges({
  title,
  revision,
  revisionLabel,
  changes,
  coverage,
}: {
  title: string;
  revision: string;
  revisionLabel: string;
  changes: CycleReport["introduced"];
  coverage: CycleReport["previous"];
}) {
  return (
    <section aria-label={title} className="min-w-0 bg-[#141a17] p-2">
      <strong>
        {title} · {changes.total}
      </strong>
      <p title={revision}>
        {revisionLabel} ·{" "}
        <code>{revision.slice(0, SHORT_REVISION_LENGTH)}</code>
      </p>
      {Object.values(coverage).some((count) => count > 0) && (
        <div className="text-xs text-amber-300">
          {tr("省略", "Skipped")} {coverage.skipped} ·{" "}
          {tr("構文解析失敗", "Parse errors")} {coverage.parseErrors} ·{" "}
          {tr("未解決", "Unresolved")} {coverage.unresolved}
        </div>
      )}
      {changes.paths.length === 0 && (
        <p>{tr("確認できた参照はありません。", "No confirmed changes.")}</p>
      )}
      {changes.total > changes.paths.length && (
        <p>
          {tr("表示件数", "Shown")} {changes.paths.length} / {changes.total}
        </p>
      )}
      {changes.paths.length > 0 && (
        <ul className="m-0 mt-1 max-h-52 list-none overflow-auto p-0">
          {changes.paths.map(({ steps, omittedSteps }) => (
            <li
              key={JSON.stringify([steps[0].from, steps[0].to])}
              className="border-t border-grove-line py-1 wrap-anywhere"
            >
              <ol className="m-0 pl-6">
                {steps.map(({ from, to, line }, index) => (
                  <Fragment key={from}>
                    {omittedSteps > 0 && index === steps.length - 1 && (
                      <li className="text-grove-dim">
                        {tr(
                          `${omittedSteps} 件の途中の参照を省略`,
                          `${omittedSteps} intermediate references omitted`,
                        )}
                      </li>
                    )}
                    <li className={index === 0 ? "font-semibold" : undefined}>
                      <code>
                        {from}:{line}
                      </code>
                      <span aria-hidden="true"> → </span>
                      <span className="sr-only">
                        {tr(" 参照先 ", " imports ")}
                      </span>
                      <code>{to}</code>
                    </li>
                  </Fragment>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function SourceCycles({
  report,
  base,
  target,
}: {
  report: CycleReport;
  base: string;
  target: string;
}) {
  const title = tr("循環するソース参照", "Circular source references");
  const incomplete = [
    ...Object.values(report.previous),
    ...Object.values(report.current),
  ].some((count) => count > 0);
  return (
    <section aria-label={title} className="my-3 space-y-1">
      <h4 className="font-semibold">{title}</h4>
      <p>
        {tr(
          "TS・JS の静的な相対 import と再エクスポートを調べます。型専用の参照も含みます。各経路の先頭が変更された参照です。",
          "Scans static relative TS/JS imports and re-exports, including type-only references. The first step in each path is the changed reference.",
        )}
      </p>
      {incomplete && (
        <div className="text-xs text-amber-300">
          {tr(
            "一部の参照を確認できませんでした。",
            "Some references could not be checked.",
          )}
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <CycleChanges
          title={tr("解消された循環参照", "Removed circular references")}
          revision={base}
          revisionLabel={tr("比較元", "Before")}
          changes={report.resolved}
          coverage={report.previous}
        />
        <CycleChanges
          title={tr("追加された循環参照", "Added circular references")}
          revision={target}
          revisionLabel={tr("比較先", "After")}
          changes={report.introduced}
          coverage={report.current}
        />
      </div>
    </section>
  );
}
