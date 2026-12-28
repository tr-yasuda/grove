import { useState } from "react";
import type { Point } from "../../../src/store.ts";
import type { SarifSourceRevision } from "../../../src/modules/build/sarifSource.ts";
import { ja, tr } from "../../shared/ja.ts";
import {
  sarifLevels,
  type SarifReport,
  type SarifLocation,
} from "./parseSarifReport.ts";
import { SarifSourcePreview } from "./SarifSourcePreview.tsx";

const FINDINGS_PER_PAGE = 20;
const severityLabel = {
  error: tr("エラー", "Error"),
  warning: tr("警告", "Warning"),
  note: tr("注記", "Note"),
  none: tr("なし", "None"),
};

function displayLocation({
  path,
  reportedLine,
  reportedColumn,
}: SarifLocation) {
  if (!path) return "";
  const line = reportedLine ? ":" + reportedLine : "";
  const column = reportedColumn ? ":" + reportedColumn : "";
  return path + line + column;
}

export function SarifFindings({
  id,
  report,
  points,
}: {
  id: string;
  report: SarifReport;
  points: readonly Point[];
}) {
  const [rule, setRule] = useState("");
  const [severity, setSeverity] = useState("");
  const [path, setPath] = useState("");
  const [page, setPage] = useState(0);
  const [showBaseline, setShowBaseline] = useState(false);
  const [revisionInput, setRevisionInput] = useState("");
  const [supplied, setSupplied] = useState<SarifSourceRevision>();
  const [selection, select] = useState<string>();
  const candidate = revisionInput.trim().toLowerCase();
  const validRevision = /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(candidate);
  const baselineCount = report.findings.filter(
    ({ baselineOnly }) => baselineOnly,
  ).length;
  const findings = report.findings.filter(
    ({ baselineOnly }) => baselineOnly === showBaseline,
  );
  const hasUnverified = findings.some(({ locations }) =>
    locations.some(({ source }) => source && !source.revision),
  );
  const ruleQuery = rule.trim().toLowerCase();
  const pathQuery = path.trim().toLowerCase();
  const matches = findings.filter(
    (finding) =>
      (!ruleQuery || finding.rule?.toLowerCase().includes(ruleQuery)) &&
      (!severity || severity === finding.severity) &&
      (!pathQuery ||
        finding.locations.some(({ path }) =>
          path.toLowerCase().includes(pathQuery),
        )),
  );
  const pageCount = Math.ceil(matches.length / FINDINGS_PER_PAGE);
  const visible = matches.slice(
    page * FINDINGS_PER_PAGE,
    (page + 1) * FINDINGS_PER_PAGE,
  );

  function moveToPage(next: number) {
    setPage(next);
    select(undefined);
  }

  return (
    <>
      {report.incomplete && (
        <p>
          {tr(
            "解析結果の欠落、実行失敗、または外部プロパティの記録があります。各実行の results にある指摘を表示します。",
            "The report has missing results, a failed run, or external properties. The list shows findings from each run’s results.",
          )}
        </p>
      )}
      {baselineCount > 0 && (
        <fieldset className="my-2 flex min-w-0 flex-wrap gap-1 border-0 p-0">
          <legend className="sr-only">
            {tr("指摘の比較", "Finding comparison")}
          </legend>
          <button
            type="button"
            className={showBaseline ? "" : "selected"}
            aria-pressed={!showBaseline}
            onClick={() => {
              setShowBaseline(false);
              moveToPage(0);
            }}
          >
            {tr("今回の指摘", "Current findings")}
          </button>
          <button
            type="button"
            className={showBaseline ? "selected" : ""}
            aria-pressed={showBaseline}
            onClick={() => {
              setShowBaseline(true);
              moveToPage(0);
            }}
          >
            {tr("前回のみの指摘", "Baseline only")} · {baselineCount}
          </button>
        </fieldset>
      )}
      {hasUnverified && (
        <form
          className="my-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (validRevision && supplied?.revision !== candidate)
              setSupplied({ kind: "supplied", revision: candidate });
          }}
        >
          <p>
            {tr(
              "解析時の版は未確認です。",
              "The analysis revision is unverified.",
            )}
          </p>
          <label className="block">
            {tr("既知の解析コミット ID", "Known analysis commit ID")}
            <input
              name="sarifRevision"
              value={revisionInput}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setRevisionInput(event.target.value);
                setSupplied(undefined);
                select(undefined);
              }}
            />
          </label>
          {points.length > 0 && (
            <label className="mb-2 block">
              {tr(
                "または解析時のチェックポイント",
                "Or the analysis checkpoint",
              )}
              <select
                className="block w-full min-w-0 max-w-full"
                value={
                  points.some((point) => point.rev === candidate)
                    ? candidate
                    : ""
                }
                onChange={(event) => {
                  setRevisionInput(event.target.value);
                  setSupplied(undefined);
                  select(undefined);
                }}
              >
                <option value="">
                  {tr("チェックポイントを選ぶ", "Choose a checkpoint")}
                </option>
                {Array.from(
                  new Map(points.map((point) => [point.rev, point])).values(),
                ).map(({ rev, label }) => (
                  <option key={rev} value={rev}>
                    {ja(label)} · {rev.slice(0, 12)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="submit"
            aria-disabled={!validRevision || supplied?.revision === candidate}
          >
            {supplied
              ? tr("指定版を使用中", "Using specified revision")
              : tr("指定版を使う", "Use specified revision")}
          </button>
        </form>
      )}
      {findings.length > 0 && (
        <div className="grid grid-cols-2 gap-x-3">
          <label>
            {tr("ルール", "Rule")}
            <input
              spellCheck={false}
              value={rule}
              onChange={(event) => {
                setRule(event.target.value);
                moveToPage(0);
              }}
            />
          </label>
          <label>
            {tr("深刻度", "Severity")}
            <select
              className="mt-1.5 block w-full min-w-0 max-w-full"
              value={severity}
              onChange={(event) => {
                setSeverity(event.target.value);
                moveToPage(0);
              }}
            >
              <option value="">{tr("すべて", "All")}</option>
              {sarifLevels.map((level) => (
                <option key={level} value={level}>
                  {severityLabel[level]}
                </option>
              ))}
            </select>
          </label>
          <label className="col-span-2">
            {tr("ファイルのパス", "File path")}
            <input
              spellCheck={false}
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
                moveToPage(0);
              }}
            />
          </label>
        </div>
      )}
      <output className="mb-1 block text-xs text-grove-dim">
        {tr(
          `指摘 ${matches.length} / ${findings.length} 件`,
          `Findings: ${matches.length} of ${findings.length}`,
        )}
      </output>
      <ol className="m-0 list-none p-0">
        {visible.map((finding) => (
          <li
            key={finding.id}
            className="border-t border-grove-line py-2 wrap-anywhere"
          >
            <div className="flex flex-wrap items-baseline gap-2 text-xs text-grove-dim">
              {finding.suppressionAccepted && (
                <span className="rounded-sm border border-grove-line px-1">
                  {tr("抑制済み", "Suppressed")}
                </span>
              )}
              {finding.severity && (
                <span
                  className={
                    finding.severity === "error" && !finding.suppressionAccepted
                      ? "text-red-300"
                      : ""
                  }
                >
                  {severityLabel[finding.severity]}
                </span>
              )}
              {finding.rule && <code>{finding.rule}</code>}
              <span>{finding.tool}</span>
            </div>
            <div className="my-1 whitespace-pre-wrap">
              {finding.message ||
                tr("指摘本文の記録がありません。", "No message was recorded.")}
            </div>
            {finding.locations.map((location, index) => {
              const { source, region } = location;
              const revision = source && (source.revision ?? supplied);
              const label = displayLocation(location);
              const key = JSON.stringify([
                finding.id,
                index,
                revision?.revision,
              ]);
              if (!label) return null;
              return (
                <div key={index} className="mt-1">
                  {source && revision && region ? (
                    <>
                      <button
                        type="button"
                        className="h-auto max-w-full text-left whitespace-normal wrap-anywhere"
                        aria-label={tr(label + " を開く", "Open " + label)}
                        aria-expanded={selection === key}
                        onClick={() =>
                          select(selection === key ? undefined : key)
                        }
                      >
                        <code>{label}</code>
                      </button>
                      {selection === key && (
                        <SarifSourcePreview
                          key={key}
                          id={id}
                          path={source.path}
                          revision={revision}
                          region={region}
                          columns={finding.columns}
                          newlines={finding.newlines}
                        />
                      )}
                    </>
                  ) : (
                    <>
                      <code className="block text-xs text-grove-dim">
                        {label}
                      </code>
                      {!finding.baselineOnly && (!source || !region) && (
                        <small className="block text-grove-dim">
                          {tr(
                            "ソースを開けるパス・位置・版を確認できません。",
                            "The path, location, or revision cannot be used to open the source.",
                          )}
                        </small>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </li>
        ))}
      </ol>
      {pageCount > 1 && (
        <nav
          aria-label={tr("SARIF のページ", "SARIF pages")}
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            disabled={page === 0}
            onClick={() => {
              moveToPage(page - 1);
            }}
          >
            {tr("前のページ", "Previous page")}
          </button>
          <span aria-live="polite">
            {page + 1} / {pageCount}
          </span>
          <button
            type="button"
            disabled={page + 1 === pageCount}
            onClick={() => {
              moveToPage(page + 1);
            }}
          >
            {tr("次のページ", "Next page")}
          </button>
        </nav>
      )}
    </>
  );
}
