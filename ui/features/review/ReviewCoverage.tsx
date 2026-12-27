import type { editor } from "monaco-editor/editor/editor.api.js";
import { useLayoutEffect, useRef, useState } from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { readLcovHits } from "../build/lcov.ts";
import { editorPanel } from "../editor/editorStyles.ts";
import { textVersion } from "../editor/textVersion.ts";
import {
  coverageOfAddedLines,
  type CoverageStatus,
  type Range,
} from "./coverageLines.ts";
import "./reviewCoverage.css";

export const coverageTitle = tr(
  "追加行のカバレッジ",
  "Coverage of added lines",
);

const failures = {
  busy: tr(
    "このセッションで実行中の処理を停止してから計測してください。",
    "Stop the current operation in this session before measuring coverage.",
  ),
  stale: tr(
    "表示中の版と作業ツリーの一致を確認できません。変更を再読み込みして計測し直してください。",
    "Could not match the displayed revision to the worktree. Refresh the changes and run coverage again.",
  ),
  unavailable: tr(
    "Vitest と @vitest/coverage-v8 を作業ツリーのルートの node_modules に導入してください。",
    "Install Vitest and @vitest/coverage-v8 in node_modules at the worktree root.",
  ),
  unsupportedVersion: tr(
    "Vitest 4.1 以降の 4.x または 5.x と、同じ版の @vitest/coverage-v8 が必要です。",
    "Use Vitest 4.1 or later in the 4.x series, or Vitest 5.x, with the matching version of @vitest/coverage-v8.",
  ),
  cancelled: tr("計測を中断しました。", "Coverage run stopped."),
  testFailed: tr(
    "Vitest の実行に失敗しました。作業ツリーのルートで Vitest を実行してエラーを確認してください。",
    "Vitest failed. Run Vitest from the worktree root to inspect the error.",
  ),
  worktreeUnreadable: tr(
    "作業ツリーを読み取れませんでした。変更を再読み込みして計測し直してください。",
    "Could not read the worktree. Refresh the changes and run coverage again.",
  ),
  temporary: tr(
    "計測用の一時ディレクトリを準備または削除できませんでした。一時ディレクトリの空き容量と権限を確認してください。",
    "Could not create or remove the temporary report directory. Check the available space and permissions.",
  ),
  reportMissing: tr(
    "今回の LCOV レポートを読み込めませんでした。Vitest のカバレッジ設定を確認してください。",
    "Could not read the LCOV report for this run. Check the Vitest coverage configuration.",
  ),
  reportTooLarge: tr(
    "LCOV レポートが読み込み上限を超えています。Vitest の計測対象を絞ってください。",
    "The LCOV report exceeds the import limit. Narrow the files Vitest measures.",
  ),
};
const statuses = [
  { status: "covered", label: tr("実行済みの追加行", "Covered added lines") },
  { status: "uncovered", label: tr("未実行の追加行", "Uncovered added lines") },
  {
    status: "unrecorded",
    label: tr("未記録の追加行", "Unrecorded added lines"),
  },
] as const;

function lineLabel(label: string, ranges: readonly Range[]) {
  if (!ranges.length) return;
  const lines = ranges
    .map(({ start, end }) => (start === end ? start : `${start}–${end}`))
    .join(", ");
  return tr(`${label} ${lines}`, `${label}: ${lines}`);
}

export function ReviewCoverage({
  panelId,
  session,
  path,
  target,
  displayedSource,
  view,
}: {
  panelId: string;
  session: string;
  path: string;
  target: string;
  displayedSource: string;
  view: editor.IStandaloneDiffEditor;
}) {
  const currentRequest = useRef<{ nonce: string; cancelled: boolean }>(
    undefined,
  );
  const active = useRef(false);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [hits, setHits] = useState<ReadonlyMap<number, boolean>>();
  const [addedLines, setAddedLines] =
    useState<Record<CoverageStatus, Range[]>>();

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (currentRequest.current)
        void call(
          "cancelReviewCoverage",
          session,
          currentRequest.current.nonce,
        ).catch(() => {});
    };
  }, [session]);

  useLayoutEffect(() => {
    if (!hits) return;
    const decorations = view.getModifiedEditor().createDecorationsCollection();
    const updateLines = () => {
      const changes = view.getLineChanges();
      if (!changes) return;
      const coverage = coverageOfAddedLines(changes, hits);
      setAddedLines(coverage);
      decorations.set(
        statuses.flatMap(({ status, label }) =>
          coverage[status].map(({ start, end }) => ({
            range: {
              startLineNumber: start,
              endLineNumber: end,
              startColumn: 1,
              endColumn: 1,
            },
            options: {
              isWholeLine: true,
              linesDecorationsClassName: `grove-coverage-${status}`,
              linesDecorationsTooltip: label,
            },
          })),
        ),
      );
    };
    const listener = view.onDidUpdateDiff(updateLines);
    updateLines();
    return () => {
      listener.dispose();
      decorations.clear();
    };
  }, [hits, view]);

  async function measure() {
    if (currentRequest.current) return;
    const request = { nonce: crypto.randomUUID(), cancelled: false };
    currentRequest.current = request;
    setRunning(true);
    setError("");
    setHits(undefined);
    setAddedLines(undefined);
    try {
      const version = await textVersion(
        displayedSource.replaceAll("\r\n", "\n"),
      );
      if (!active.current) return;
      if (request.cancelled) {
        setError(failures.cancelled);
        return;
      }
      const result = await call(
        "measureReviewCoverage",
        session,
        path,
        target,
        version,
        request.nonce,
      );
      if (!active.current || currentRequest.current !== request) return;
      if (request.cancelled) {
        setError(failures.cancelled);
        return;
      }
      if (result.kind !== "measured") {
        setError(failures[result.kind]);
        return;
      }
      if (result.path !== path) {
        setError(failures.stale);
        return;
      }
      const report = readLcovHits(result.report, [path, result.absolutePath]);
      if ("error" in report)
        setError(
          report.error === "tooLarge"
            ? failures.reportTooLarge
            : failures.reportMissing,
        );
      else setHits(report.hits);
    } catch {
      if (active.current) setError(failures.testFailed);
    } finally {
      if (currentRequest.current === request)
        currentRequest.current = undefined;
      if (active.current) {
        setRunning(false);
        setStopping(false);
      }
    }
  }

  async function cancel() {
    const request = currentRequest.current;
    if (!request) return;
    request.cancelled = true;
    setStopping(true);
    try {
      await call("cancelReviewCoverage", session, request.nonce);
    } catch {
      if (active.current && currentRequest.current === request) {
        request.cancelled = false;
        setStopping(false);
        setError(
          tr("停止を要求できませんでした。", "Could not request a stop."),
        );
      }
    }
  }

  return (
    <section id={panelId} aria-label={coverageTitle} className={editorPanel}>
      <p className="mt-0 mb-2">
        {tr(
          "作業ツリーのルートから Vitest 4.1 以降の 4.x または 5.x と、同じ版の V8 provider を実行します。信頼できるプロジェクトで計測してください。",
          "Runs Vitest 4.1 or later in the 4.x series, or Vitest 5.x, with its matching V8 provider from the worktree root. Only run tests in a trusted project.",
        )}
      </p>
      <button
        type="button"
        className="primary aria-disabled:opacity-55"
        aria-disabled={running}
        onClick={() => void measure()}
      >
        {tr("Vitest で計測する", "Run with Vitest")}
      </button>
      {running && (
        <>
          <button
            type="button"
            className="ml-2"
            disabled={stopping}
            onClick={() => void cancel()}
          >
            {tr("計測を停止", "Stop coverage run")}
          </button>
          <output className="ml-2">
            {stopping
              ? tr("停止中…", "Stopping…")
              : tr("計測中…", "Measuring…")}
          </output>
        </>
      )}
      {error && (
        <p role="alert" className="my-1">
          {error}
        </p>
      )}
      <div aria-live="polite">
        {addedLines && (
          <ul
            aria-label={tr(
              "追加行の計測結果",
              "Coverage results for added lines",
            )}
            className="my-2 list-none p-0"
          >
            {statuses.map(({ status, label }) => {
              const lines = lineLabel(label, addedLines[status]);
              return (
                lines && (
                  <li key={status} className="flex gap-2">
                    <span
                      className={`grove-coverage-swatch grove-coverage-${status}`}
                      aria-hidden="true"
                    />
                    <span>{lines}</span>
                  </li>
                )
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
