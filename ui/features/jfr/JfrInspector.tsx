import { useLayoutEffect, useRef, useState } from "react";
import type {
  JfrFailure,
  JfrResult,
} from "../../../src/modules/jfr/profile.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { JfrResults } from "./JfrResults.tsx";

const failureMessages: Record<JfrFailure, [string, string]> = {
  busy: [
    "別の JFR を分析中です。終了後にもう一度分析してください。",
    "Another JFR recording is being analyzed. Try again when it finishes.",
  ],
  cancelled: ["分析を中断しました。", "Analysis cancelled."],
  changed: [
    "作業ツリー内の通常ファイルを読み取れませんでした。記録の書き出しを完了して開き直してください。",
    "Could not read a regular file in the worktree. Finish writing the recording and reopen it.",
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

export default function JfrInspector({
  session,
  path,
  onOpened,
}: {
  session: string;
  path?: string;
  onOpened?: () => void;
}) {
  const [state, setState] = useState<
    JfrResult | { kind: "idle" | "running" | "stopping" }
  >({ kind: "idle" });
  const pending = useRef<string>(undefined);
  useLayoutEffect(
    () => () => {
      const previous = pending.current;
      pending.current = undefined;
      if (previous)
        void call("cancelJfrAnalysis", session, previous).catch(() => {});
    },
    [session, path],
  );

  async function analyze() {
    const request = pending.current;
    if (request) {
      if (state.kind === "stopping") return;
      setState({ kind: "stopping" });
      await call("cancelJfrAnalysis", session, request).catch(() => {});
      return;
    }
    const next = crypto.randomUUID();
    pending.current = next;
    setState({ kind: "running" });
    const result = await (
      path
        ? call("analyzeJfr", session, path, next)
        : call("chooseJfr", session, next)
    ).catch((): JfrResult => ({ kind: "failed" }));
    if (pending.current !== next) return;
    pending.current = undefined;
    setState(result);
    if (result.kind === "analyzed") onOpened?.();
  }

  const running = state.kind === "running" || state.kind === "stopping";
  const failure =
    state.kind !== "idle" &&
    state.kind !== "running" &&
    state.kind !== "stopping" &&
    state.kind !== "analyzed"
      ? tr(...failureMessages[state.kind])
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
        <button
          type="button"
          className="primary px-3"
          aria-disabled={state.kind === "stopping" || undefined}
          onClick={() => void analyze()}
        >
          {running
            ? tr("分析を中断", "Cancel analysis")
            : !path
              ? tr("記録を選んで分析", "Choose recording")
              : state.kind === "analyzed"
                ? tr("再分析する", "Analyze again")
                : tr("分析する", "Analyze")}
        </button>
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
      {running && (
        <output className="mt-3 block text-[#a4b4aa]">
          {state.kind === "stopping"
            ? tr("分析を中断しています…", "Cancelling analysis…")
            : tr(
                "実行サンプルを読み取っています…",
                "Reading execution samples…",
              )}
        </output>
      )}
      {failure &&
        (state.kind === "cancelled" ? (
          <output className="mt-3 block max-w-2xl text-[#a4b4aa]">
            {failure}
          </output>
        ) : (
          <p role="alert" className="mt-3 max-w-2xl text-[#d8c4a4]">
            {failure}
          </p>
        ))}
      {state.kind === "analyzed" && (
        <>
          {state.recordingName && (
            <p className="mt-2 font-mono text-xs wrap-anywhere">
              {state.recordingName}
            </p>
          )}
          <JfrResults profile={state.profile} />
        </>
      )}
    </section>
  );
}
