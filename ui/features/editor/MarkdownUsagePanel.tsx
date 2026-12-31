import { useLayoutEffect, useRef } from "react";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import {
  editorAction,
  editorError,
  editorLocationRow,
  editorPanel,
} from "./editorStyles.ts";
import type {
  MarkdownUsageMatch,
  MarkdownUsageResult,
} from "./markdownUsageSearch.ts";

export function MarkdownUsagePanel({
  result,
  open,
  close,
  error,
}: {
  result: MarkdownUsageResult | { kind: "loading" | "failed" };
  open: (match: MarkdownUsageMatch) => void;
  close: () => void;
  error?: string;
}) {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => panel.current?.focus(), []);
  useLayoutEffect(() => {
    const section = panel.current;
    if (!section) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    section.addEventListener("keydown", escape);
    return () => section.removeEventListener("keydown", escape);
  }, [close]);

  return (
    <section
      ref={panel}
      aria-label={tr("見出しへのリンクを検索", "Find links to heading")}
      className={`${editorPanel} max-sm:fixed max-sm:inset-x-2 max-sm:bottom-2 max-sm:z-40 max-sm:max-h-[55vh]! max-sm:rounded-lg max-sm:border! max-sm:shadow-xl`}
      tabIndex={-1}
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        {result.kind === "matches" && (
          <p className="m-0 min-w-0 font-semibold">
            {result.label}{" "}
            <code className="block text-xs font-normal text-[#abc8b9]">
              {result.path}#{result.slug}
            </code>
          </p>
        )}
        <button
          type="button"
          className={`${editorAction} ms-auto shrink-0`}
          onClick={close}
        >
          {tr("閉じる", "Close")}
        </button>
      </div>
      <output className="my-2 block text-xs">
        {result.kind === "loading" &&
          tr("リンクを検索しています…", "Searching for links…")}
        {result.kind === "size" &&
          tr(
            "原稿が 512 KiB を超えています。文書を分けてから検索してください。",
            "This document exceeds 512 KiB. Split it before searching.",
          )}
        {result.kind === "timeout" &&
          tr(
            "検索が時間内に終わりませんでした。ほかの処理が終了してから再試行してください。",
            "Search timed out. Try again after other tasks finish.",
          )}
        {result.kind === "missing" &&
          tr(
            "文書直下の見出し行にカーソルを置いてください。",
            "Place the cursor on the line of a top-level heading.",
          )}
        {result.kind === "matches" && (
          <>
            <span className="block">
              {result.matches.length
                ? tr(
                    `${result.matches.length} 件のリンクが見つかりました。`,
                    `Found ${result.matches.length} ${result.matches.length === 1 ? "link" : "links"}.`,
                  )
                : tr(
                    "検索できた範囲ではリンクが見つかりませんでした。",
                    "No links were found in the files searched.",
                  )}
            </span>
            {result.localOnly && (
              <span className="block">
                {tr(
                  "未保存の編集があるため、この文書内だけを検索しました。作業ツリー全体を調べるには、保存してから検索し直してください。",
                  "Only this document was searched because it has unsaved edits. Save and search again to include the worktree.",
                )}
              </span>
            )}
            {result.unread > 0 && (
              <span className="block">
                {tr(
                  `${result.unread} 件のファイルを読み込めませんでした。`,
                  `Could not read ${result.unread} ${result.unread === 1 ? "file" : "files"}.`,
                )}
              </span>
            )}
            {result.omitted > 0 && (
              <span className="block">
                {tr(
                  `${result.omitted} 件のリンクの位置を確認できませんでした。`,
                  `Could not locate ${result.omitted} ${result.omitted === 1 ? "link" : "links"}.`,
                )}
              </span>
            )}
            {result.limited && (
              <span className="block">
                {tr(
                  "検索上限に達しました。表示中の結果は検索できた範囲のものです。",
                  "The search stopped at its limit. The results show only what was searched.",
                )}
              </span>
            )}
          </>
        )}
      </output>
      {result.kind === "failed" && (
        <p role="alert" className={editorError}>
          {tr("リンクを検索できませんでした。", "Could not search for links.")}
        </p>
      )}
      {error && (
        <p role="alert" className={editorError}>
          {error}
        </p>
      )}
      {result.kind === "matches" && result.matches.length > 0 && (
        <ul className="m-0 list-none p-0">
          {result.matches.map((match) => (
            <li key={JSON.stringify([match.path, match.line, match.column])}>
              <button
                type="button"
                className={`${editorLocationRow} py-1.5! hover:bg-grove-sel`}
                onClick={() => open(match)}
              >
                <span className="block text-[#94d8b2]">
                  {match.path}:{match.line}:{match.column}
                </span>{" "}
                <code className="block text-xs">{match.excerpt}</code>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
