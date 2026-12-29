import { useLayoutEffect, useRef, useState } from "react";
import type {
  JfrFailure,
  JfrResult,
} from "../../../src/modules/jfr/profile.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { JfrComparison } from "./JfrComparison.tsx";
import { JfrResults } from "./JfrResults.tsx";

const failureMessages: Record<JfrFailure, [string, string]> = {
  busy: [
    "別の JFR を分析中です。終了後にもう一度分析してください。",
    "Another JFR recording is being analyzed. Try again when it finishes.",
  ],
  cancelled: ["分析を中断しました。", "Analysis cancelled."],
  changed: [
    "JFR ファイルを開けませんでした。書き出し済みの .jfr ファイルが保存先にあることを確認して開き直してください。シンボリックリンクやハードリンクの場合は、記録をコピーして開いてください。",
    "Could not open the JFR file. Check that the completed .jfr file is still at its saved location, then reopen it. For a symbolic or hard link, make and open a copy of the recording.",
  ],
  invalid: [
    "JFR 記録を読み取れませんでした。破損していない記録と、記録形式に対応する JDK を確認してください。",
    "Could not read the JFR recording. Check the file and use a JDK that can read its format.",
  ],
  jdkUnavailable: [
    "JDK 17 以降の java を利用できません。GROVE_JFR_JAVA、JAVA_HOME、PATH を確認して Grove を起動し直してください。",
    "Java from JDK 17 or later is unavailable. Check GROVE_JFR_JAVA, JAVA_HOME, or PATH and restart Grove.",
  ],
  limit: [
    "イベント数または集計の上限を超えました。短い時間の記録を開いてください。",
    "The recording exceeded the event or analysis limit. Open a shorter recording.",
  ],
  sizeLimit: [
    "記録が 64 MiB を超えています。小さい記録を開いてください。",
    "The recording exceeds 64 MiB. Open a smaller recording.",
  ],
  timeout: [
    "分析が 30 秒以内に完了しませんでした。短い時間の記録でやり直してください。",
    "Analysis did not finish within 30 seconds. Try a shorter recording.",
  ],
  failed: [
    "JFR を分析できませんでした。一時ディレクトリーの空き容量と JDK を確認してから再試行してください。",
    "Could not analyze the JFR recording. Check the temporary directory's available space and the JDK, then retry.",
  ],
};

type AnalyzedRecording = Extract<JfrResult, { kind: "analyzed" }>;
type AnalysisTarget = "baseline" | "comparison";
type AnalysisRequest = {
  id: string;
  target: AnalysisTarget;
  stopping: boolean;
};

export default function JfrInspector({
  session,
  path,
  onOpened,
}: {
  session: string;
  path?: string;
  onOpened?: () => void;
}) {
  const [baseline, setBaseline] = useState<AnalyzedRecording>();
  const [comparison, setComparison] = useState<
    AnalyzedRecording & { requestId: string }
  >();
  const [failure, setFailure] = useState<JfrFailure>();
  const [active, setActive] = useState<AnalysisRequest>();
  const pending = useRef<AnalysisRequest>(undefined);
  const chooseComparison = useRef<HTMLButtonElement>(null);
  useLayoutEffect(
    () => () => {
      const previous = pending.current;
      pending.current = undefined;
      if (previous && !previous.stopping)
        void call("cancelJfrAnalysis", session, previous.id).catch(() => {});
    },
    [session],
  );

  async function analyze(target: AnalysisTarget) {
    const request = pending.current;
    if (request) {
      if (request.target !== target || request.stopping) return;
      const stopping = { ...request, stopping: true };
      pending.current = stopping;
      setActive(stopping);
      await call("cancelJfrAnalysis", session, request.id).catch(() => {});
      return;
    }
    const next = { id: crypto.randomUUID(), target, stopping: false };
    pending.current = next;
    setActive(next);
    setFailure(undefined);
    if (target === "baseline") {
      setBaseline(undefined);
      setComparison(undefined);
    }

    const result = await (
      target === "baseline" && path
        ? call("analyzeJfr", session, path, next.id)
        : call("chooseJfr", session, next.id)
    ).catch((): JfrResult => ({ kind: "failed" }));
    const completed = pending.current;
    if (completed?.id !== next.id) return;
    pending.current = undefined;
    setActive(undefined);
    if (completed.stopping) setFailure("cancelled");
    else if (result.kind !== "analyzed") setFailure(result.kind);
    else if (target === "comparison")
      setComparison({ ...result, requestId: next.id });
    else {
      setBaseline(result);
      onOpened?.();
    }
  }

  function leaveComparison() {
    setComparison(undefined);
    setFailure(undefined);
    if (pending.current?.target === "comparison") void analyze("comparison");
    chooseComparison.current?.focus();
  }

  const previousComparison = comparison
    ? tr(
        " 前回の比較結果を表示しています。",
        " The previous comparison is still displayed.",
      )
    : "";
  const failureText = failure
    ? tr(...failureMessages[failure]) + previousComparison
    : undefined;

  return (
    <section
      aria-label={tr("JFR プロファイル", "JFR profile")}
      className="@container min-w-0 overflow-auto px-4 pt-3 pb-5 text-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">
          {tr("JFR プロファイル", "JFR profile")}
        </h2>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="primary px-3"
            aria-disabled={
              active?.target === "comparison" || active?.stopping || undefined
            }
            onClick={() => void analyze("baseline")}
          >
            {active?.target === "baseline"
              ? tr("分析を中断", "Cancel analysis")
              : !path
                ? tr("記録を選んで分析", "Choose recording")
                : baseline
                  ? tr("再分析する", "Analyze again")
                  : tr("分析する", "Analyze")}
          </button>
          {baseline && (
            <button
              ref={chooseComparison}
              type="button"
              aria-disabled={active?.stopping || undefined}
              onClick={() => void analyze("comparison")}
            >
              {active?.target === "comparison"
                ? tr("比較の分析を中断", "Cancel comparison analysis")
                : tr("比較する記録を選ぶ", "Choose recording to compare")}
            </button>
          )}
        </div>
      </header>
      <p className="mt-3 max-w-2xl text-[#a4b4aa]">
        {path
          ? tr(
              "Git の対象ファイルは、記録全体が Grove のチェックポイントに残ります。ここでは機密情報を含まない、信頼できる記録を開いてください。",
              "Grove checkpoints retain the entire recording if Git tracks it or can add it. Open trusted recordings without sensitive data here.",
            )
          : tr(
              "書き出しを終えた信頼できる記録を選んでください。Git に残したくない記録は、作業ツリーの外か Git の無視対象に置いてください。",
              "Choose a finished recording from a trusted source. Keep recordings you want out of Git outside the worktree or in a location Git ignores.",
            )}
      </p>
      {active && (
        <output className="mt-3 block text-[#a4b4aa]">
          {active.stopping
            ? tr("分析を中断しています…", "Cancelling analysis…")
            : tr(
                "実行サンプルを読み取っています…",
                "Reading execution samples…",
              )}
          {previousComparison}
        </output>
      )}
      {failureText &&
        (failure === "cancelled" ? (
          <output className="mt-3 block max-w-2xl text-[#a4b4aa]">
            {failureText}
          </output>
        ) : (
          <p role="alert" className="mt-3 max-w-2xl text-[#d8c4a4]">
            {failureText}
          </p>
        ))}
      {baseline && (
        <div hidden={Boolean(comparison)}>
          {baseline.recordingName && (
            <p className="mt-2 font-mono text-xs wrap-anywhere">
              {baseline.recordingName}
            </p>
          )}
          <JfrResults profile={baseline.profile} />
        </div>
      )}
      {baseline && comparison && (
        <JfrComparison
          key={comparison.requestId}
          baseline={{
            name: baseline.recordingName ?? path ?? "",
            profile: baseline.profile,
          }}
          comparison={{
            name: comparison.recordingName ?? "",
            profile: comparison.profile,
          }}
          onBack={leaveComparison}
        />
      )}
    </section>
  );
}
