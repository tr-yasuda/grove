import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";

type ComparisonState<Result> =
  | { kind: "idle" | "loading" | "cancelled" | "failed" }
  | { kind: "targetMissing"; path: string }
  | { kind: "result"; comparison: Result };

export function visibleName(name: string) {
  if (name && !/[\s"\\\p{Cc}\p{Cf}]/u.test(name)) return name;
  return JSON.stringify(name).replace(
    /[\s\p{Cc}\p{Cf}]/gu,
    (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  );
}

function comparisonStatus(
  result: Exclude<ComparisonState<unknown>, { kind: "result" }>,
  busyLabel: string,
) {
  switch (result.kind) {
    case "idle":
      return null;
    case "loading":
      return <output>{busyLabel}</output>;
    case "cancelled":
      return (
        <output>{tr("比較を中止しました。", "Comparison cancelled.")}</output>
      );
    case "targetMissing":
      return (
        <p role="alert" className="wrap-anywhere text-[#ffd4c9]!">
          <code>{visibleName(result.path)}</code>{" "}
          {tr(
            "がファイル一覧からなくなりました。比較先を選び直してください。",
            "is no longer in the file list. Select another snapshot.",
          )}
        </p>
      );
    case "failed":
      return (
        <p role="alert" className="text-[#ffd4c9]!">
          {tr(
            "比較を完了できませんでした。",
            "Could not finish the comparison.",
          )}
        </p>
      );
  }
}

export function SqliteComparisonDialog<Result>({
  session,
  path,
  files,
  close,
  title,
  context,
  busyLabel = tr("比較しています…", "Comparing…"),
  runComparison,
  renderResult,
}: {
  session: string;
  path: string;
  files: readonly string[];
  close: () => void;
  title: string;
  context?: ReactNode;
  busyLabel?: string;
  runComparison: (
    session: string,
    beforePath: string,
    afterPath: string,
    signal: AbortSignal,
  ) => Promise<Result>;
  renderResult: (result: Result) => ReactNode;
}) {
  const [afterPath, setAfter] = useState("");
  const [result, setResult] = useState<ComparisonState<Result>>({
    kind: "idle",
  });
  const pending = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => pending.current?.abort(), []);

  const paths = files.filter(
    (file) => file !== path && /\.(db|sqlite3?)$/i.test(file),
  );
  const canCompare = paths.includes(afterPath);
  const targetMissing = afterPath !== "" && !canCompare;
  if (targetMissing) {
    setAfter("");
    setResult({ kind: "targetMissing", path: afterPath });
  }
  useLayoutEffect(() => {
    if (result.kind === "targetMissing") pending.current?.abort();
  }, [result.kind]);

  function clearResult(kind: "idle" | "cancelled") {
    pending.current?.abort();
    setResult({ kind });
  }

  async function compare() {
    if (!canCompare || result.kind === "loading") return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setResult({ kind: "loading" });
    try {
      const comparison = await runComparison(
        session,
        path,
        afterPath,
        request.signal,
      );
      if (!request.signal.aborted) setResult({ kind: "result", comparison });
    } catch {
      if (!request.signal.aborted) setResult({ kind: "failed" });
    } finally {
      if (pending.current === request) pending.current = undefined;
    }
  }

  return (
    <Modal title={title} close={close}>
      <section className="dialog grid w-[min(940px,94vw)] min-w-0 gap-3 p-4 text-sm">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-base font-medium">{title}</h2>
          <button type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        <form
          className="grid min-w-0 gap-2 border-b border-grove-line pb-3"
          onSubmit={(event) => {
            event.preventDefault();
            void compare();
          }}
        >
          <dl className="m-0 grid min-w-0 gap-1">
            <dt className="text-xs text-[#b7c6bd]">{tr("比較元", "Before")}</dt>
            <dd className="m-0 whitespace-pre-wrap wrap-anywhere">
              {visibleName(path)}
            </dd>
          </dl>
          {context}
          <label className="grid min-w-0 gap-1">
            <span className="text-xs text-[#b7c6bd]">
              {tr("比較先", "After")}
            </span>
            <select
              value={afterPath}
              title={afterPath ? visibleName(afterPath) : undefined}
              className="w-full min-w-0 rounded border border-grove-line bg-[#17231c] p-1.5"
              onChange={(event) => {
                setAfter(event.currentTarget.value);
                clearResult("idle");
              }}
            >
              <option value="">
                {tr("静止コピーを選択", "Select a snapshot")}
              </option>
              {paths.map((file) => (
                <option key={file} value={file}>
                  {visibleName(file)}
                </option>
              ))}
            </select>
          </label>
          {paths.length === 0 && (
            <p>
              {tr(
                "同じ作業ツリーに比較できる SQLite ファイルがありません。",
                "There are no other SQLite files in this worktree.",
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={!canCompare || result.kind === "loading"}
            >
              {tr("比較を実行", "Compare")}
            </button>
            {result.kind === "loading" && (
              <button type="button" onClick={() => clearResult("cancelled")}>
                {tr("中止", "Cancel")}
              </button>
            )}
          </div>
        </form>
        {result.kind === "result"
          ? renderResult(result.comparison)
          : comparisonStatus(result, busyLabel)}
      </section>
    </Modal>
  );
}
