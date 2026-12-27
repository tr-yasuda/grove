import { useId, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { useDialogLifetime } from "../../shared/useDialogLifetime.ts";
import { PnpmAuditFindings } from "./PnpmAuditFindings.tsx";
import {
  parsePnpmAuditReport,
  type PnpmAuditReportResult,
} from "./parsePnpmAuditReport.ts";

const parseErrorMessage = {
  invalid: tr(
    "pnpm audit --json の出力を確認してください。生成中の場合は完了後に読み直してください。",
    "Check the output of pnpm audit --json. Try again when generation is complete.",
  ),
  auditFailed: tr(
    "ファイルに pnpm のエラーが記録されています。pnpm を実行した端末でエラーを確認してください。",
    "The file contains a pnpm error. Check the terminal where you ran pnpm.",
  ),
  tooLarge: tr(
    "JSON のサイズまたは明細が読み込み上限を超えました。対象を絞ったレポートを指定してください。",
    "The JSON size or record count exceeds the limit. Choose a report with a narrower scope.",
  ),
};

export function PnpmAuditReport({ id }: { id: string }) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  return (
    <section className="mb-3 border-b border-grove-line pb-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {tr("pnpm 監査レポート", "pnpm audit report")}
      </button>
      <div id={panel}>{open && <PnpmAuditReportBody id={id} />}</div>
    </section>
  );
}

function PnpmAuditReportBody({ id }: { id: string }) {
  const active = useDialogLifetime();
  const pathHelp = useId();
  const [path, setPath] = useState("");
  const [result, setResult] = useState<
    PnpmAuditReportResult | "reading" | "readFailed"
  >();
  const reading = result === "reading";
  const report =
    typeof result === "object" && "advisories" in result ? result : undefined;

  async function readReport() {
    setResult("reading");
    try {
      const text = await call("read", id, path.replace(/^\.\//, ""));
      if (active.current) setResult(parsePnpmAuditReport(text));
    } catch {
      if (active.current) setResult("readFailed");
    }
  }

  return (
    <>
      <form
        className="mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!reading && path) void readReport();
        }}
      >
        <label>
          {tr("監査レポートのパス", "Audit report path")}
          <input
            aria-describedby={pathHelp}
            value={path}
            readOnly={reading}
            spellCheck={false}
            required
            onChange={(event) => {
              setPath(event.target.value);
              setResult(undefined);
            }}
          />
        </label>
        <button
          type="submit"
          className="border border-grove-line"
          aria-disabled={reading || !path}
        >
          {report
            ? tr("監査レポートを再読み込み", "Reload audit report")
            : tr("監査レポートを読み込む", "Load audit report")}
        </button>
        <p id={pathHelp} className="mt-1">
          {tr(
            "作業ツリーからの相対パス（pnpm audit --json の出力）",
            "Path relative to the worktree (pnpm audit --json output)",
          )}
        </p>
      </form>
      {reading && (
        <output className="mt-2 block text-xs text-grove-dim">
          {tr("監査レポートを読み込み中…", "Loading audit report…")}
        </output>
      )}
      {result === "readFailed" && (
        <p role="alert" className="mt-2">
          {tr(
            "レポートを読み込めませんでした。作業ツリー内の 8 MiB 以下の通常ファイルを指定し、生成が終わってから読み直してください。",
            "Could not read the report. Choose a regular file of 8 MiB or less in the worktree and try again when generation is complete.",
          )}
        </p>
      )}
      {typeof result === "object" && "error" in result && (
        <p role="alert" className="mt-2">
          {parseErrorMessage[result.error]}
        </p>
      )}
      {report && (
        <>
          <p className="mt-2">
            {tr(
              "保存済みレポートです。監査時の作業ツリー、版、監査の成否は確認できません。pnpm の標準エラーも確認してください。",
              "Saved report. The worktree and revision used for the audit and its outcome cannot be verified here. Check pnpm's stderr.",
            )}
          </p>
          {!report.advisories.length ? (
            <output className="mb-2 block text-xs">
              {report.countMismatch
                ? tr(
                    "集計に指摘がありますが、明細はありません。",
                    "The totals include advisories, but the details are missing.",
                  )
                : tr(
                    "レポートに記録された指摘は0件です。",
                    "This report contains no advisories.",
                  )}
            </output>
          ) : (
            <>
              <output className="mb-2 block text-xs">
                {tr(
                  `明細の指摘 ${report.advisories.length}件`,
                  `Advisories listed: ${report.advisories.length}`,
                )}
                {report.countMismatch && (
                  <span className="mt-1 block text-grove-dim">
                    {tr(
                      "集計と明細の内訳が異なります。",
                      "The advisory totals differ from the listed details.",
                    )}
                  </span>
                )}
              </output>
              <PnpmAuditFindings advisories={report.advisories} />
            </>
          )}
        </>
      )}
    </>
  );
}
