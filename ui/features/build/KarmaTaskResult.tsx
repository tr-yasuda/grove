import { useEffect, useId, useState } from "react";
import type { JobResult } from "../../../src/modules/build/jobResult.ts";
import type { KarmaTest } from "../../../src/modules/build/karmaReport.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { XmlTestResults } from "./XmlTestResults.tsx";

type KarmaResult = NonNullable<JobResult["karma"]>;
export type KarmaDetails = "retained" | "sourceSession";
const resultMessage: Record<KarmaResult["status"], string> = {
  passed: "",
  testsFailed: "",
  suiteError: tr(
    "ブラウザーでエラーが発生しました。タスクの出力を確認してください。",
    "The browser reported an error. Check the task output.",
  ),
  empty: tr("実行されたテストは0件でした。", "No tests ran."),
  mismatch: tr(
    "XML の集計値が明細と一致しません。",
    "The XML totals do not match the test cases.",
  ),
  invalid: tr(
    "JUnit XML を読み込めませんでした。Karma のレポーター設定を確認してください。",
    "Could not read the JUnit XML. Check the Karma reporter configuration.",
  ),
  missing: tr(
    "今回の JUnit XML が見つかりませんでした。Karma のレポーター設定を確認してください。",
    "This run produced no JUnit XML. Check the Karma reporter configuration.",
  ),
  multiple: tr(
    "出力ファイルが複数あります。ブラウザーを1つにして実行してください。",
    "There are multiple output files. Run with one browser.",
  ),
  unsafe: tr(
    "出力ファイルを照合できませんでした。ファイル名、リンク、読み取り中の変更を確認してください。",
    "Could not verify the output file. Check its name, links, and changes made while it was being read.",
  ),
  tooLarge: tr(
    "JUnit XML が読み込み上限を超えています。実行するテストを絞ってください。",
    "The JUnit XML exceeds the limit. Run fewer tests.",
  ),
  interrupted: tr(
    "実行を中断したため、JUnit XML を取り込みませんでした。",
    "The run was stopped before the JUnit XML was collected.",
  ),
  unavailable: tr(
    "JUnit XML を確認できる状態でタスクが終了しませんでした。タスクの出力を確認してください。",
    "The task did not finish in a state that allowed JUnit collection. Check the task output.",
  ),
  cleanupFailed: tr(
    "Karma の一時出力先を片付けられませんでした。",
    "Could not clean up the temporary Karma output directory.",
  ),
};

export function KarmaTaskResult({
  session,
  result,
  details,
}: {
  session: string;
  result: KarmaResult;
  details?: KarmaDetails;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const message = resultMessage[result.status];
  const summary = "passed" in result ? result : undefined;
  return (
    <section
      className="mt-2 border-t border-grove-line pt-2"
      aria-label={tr("Karma の JUnit 結果", "Karma JUnit results")}
    >
      {summary && (
        <p className="m-0 text-xs">
          {tr(
            `成功 ${summary.passed} · 失敗 ${summary.failed} · スキップ ${summary.skipped} · エラー ${summary.errors}`,
            `Passed ${summary.passed} · Failed ${summary.failed} · Skipped ${summary.skipped} · Errors ${summary.errors}`,
          )}
        </p>
      )}
      {summary && summary.suiteErrors > 0 && (
        <p className="mt-1 mb-0 text-xs">
          {tr(
            `ブラウザーエラー ${summary.suiteErrors}`,
            `Browser errors ${summary.suiteErrors}`,
          )}
        </p>
      )}
      {message && <p className="mt-1 mb-0 text-xs">{message}</p>}
      {summary?.countMismatch && result.status !== "mismatch" && (
        <p className="mt-1 mb-0 text-xs">{resultMessage.mismatch}</p>
      )}
      {summary?.runId && details !== "retained" && (
        <UnavailableKarmaDetails sourceSession={details === "sourceSession"} />
      )}
      {summary?.runId && details === "retained" && (
        <>
          <button
            type="button"
            aria-controls={panel}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open
              ? tr("Karma のテスト結果を閉じる", "Close Karma test results")
              : tr("Karma のテスト結果を開く", "Open Karma test results")}
          </button>
          <div id={panel}>
            {open && (
              <KarmaJUnitDetails
                key={summary.runId}
                session={session}
                runId={summary.runId}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}

function UnavailableKarmaDetails({
  sourceSession,
}: {
  sourceSession?: boolean;
}) {
  return (
    <output className="mt-1 block text-xs">
      {sourceSession
        ? tr(
            "保持されている詳細は分岐元のセッションで確認できます。",
            "Open the source session to view any retained details.",
          )
        : tr(
            "詳細の保持期間を過ぎています。タスクを再実行すると、新しい詳細を確認できます。",
            "The retained details are no longer available. Rerun the task to collect new details.",
          )}
    </output>
  );
}

function KarmaJUnitDetails({
  session,
  runId,
}: {
  session: string;
  runId: string;
}) {
  const [result, setResult] = useState<
    KarmaTest[] | "loading" | "expired" | "failed"
  >("loading");
  useEffect(() => {
    let current = true;
    void call("karmaResult", session, runId)
      .then((tests) => {
        if (current) setResult(tests ?? "expired");
      })
      .catch(() => {
        if (current) setResult("failed");
      });
    return () => {
      current = false;
    };
  }, [session, runId]);
  if (result === "loading")
    return <output>{tr("詳細を読み込み中…", "Loading details…")}</output>;
  if (result === "expired") return <UnavailableKarmaDetails />;
  if (result === "failed")
    return (
      <p role="alert">
        {tr(
          "詳細を読み込めませんでした。結果を開き直してください。",
          "Could not load the details. Reopen the results to try again.",
        )}
      </p>
    );
  return (
    <XmlTestResults
      session={session}
      report={{ format: "junit", tests: result, countMismatch: false }}
      source="karma"
    />
  );
}
