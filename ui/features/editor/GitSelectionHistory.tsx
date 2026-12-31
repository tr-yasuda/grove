import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { call } from "../../shared/bridge.ts";
import { english, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { SelectedCommit } from "../review/GitCommitHistory.tsx";
import { editorError } from "./editorStyles.ts";
import { HeadLineSelection } from "./HeadLineSelection.tsx";

const historyTitle = tr("選択範囲の Git 履歴", "Git history for selection");
const commitDate = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
});
const shortIdLength = 12;
const failureMessages = {
  empty: tr(
    "履歴の起点では空のファイルです。調べられる行がありません。",
    "The file is empty at the starting commit. There are no lines to inspect.",
  ),
  missing: tr(
    "履歴の起点にこのファイルがありません。作業ツリーで追加したファイルはコミットしてから調べられます。",
    "The file is absent from the starting commit. Commit a newly added file before looking up its history.",
  ),
  unsupported: tr(
    "このファイルは行範囲の履歴に対応していません。起点のファイルは 8 MiB 以下の UTF-8 テキストで、改行は LF または CRLF が必要です。",
    "Line-range history requires a regular UTF-8 text file up to 8 MiB with LF or CRLF line endings at the starting commit.",
  ),
  range: tr(
    "選択範囲に HEAD にない行が含まれています。HEAD にある行を選んでください。",
    "The selection includes lines outside the file at HEAD. Select lines that exist at HEAD.",
  ),
  timeout: tr(
    "履歴の読み込みが制限時間に達しました。調べる行を減らしてみてください。",
    "Loading history timed out. Try selecting fewer lines.",
  ),
  error: tr(
    "履歴を取得できませんでした。必要な Git オブジェクトがローカルにあるか確認してから再試行してください。",
    "Couldn’t load history. Check that the required Git objects are available locally and try again.",
  ),
};
type HistoryResult = Awaited<ReturnType<typeof call<"gitSelectionHistory">>>;
type SelectionCommit = Extract<
  HistoryResult,
  { kind: "history" }
>["commits"][number];

type HeadChoice = Extract<HistoryResult, { kind: "choose" }>;
type HistoryStart =
  | { kind: "editor" }
  | { kind: "choose"; at: HeadChoice }
  | { kind: "head"; at: HeadChoice; start: number; end: number };

type SelectionHistoryProps = {
  session: string;
  path: string;
  source: string;
  start: number;
  end: number;
  close: () => void;
};

export function GitSelectionHistory({
  session,
  path,
  source,
  start,
  end,
  close,
}: SelectionHistoryProps) {
  const [selectedCommit, selectCommit] = useState<SelectionCommit>();
  const fullCommitButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const commitGroup = useId();
  const [attempt, retry] = useState(0);
  const [startFrom, setStartFrom] = useState<HistoryStart>({ kind: "editor" });
  const [result, setResult] = useState<
    Exclude<HistoryResult, HeadChoice> | "error"
  >();
  const history =
    result !== "error" && result?.kind === "history" ? result : undefined;

  const failure =
    result === "error"
      ? failureMessages.error
      : result && result.kind !== "history"
        ? failureMessages[result.kind]
        : undefined;
  const firstLine = startFrom.kind === "head" ? startFrom.start : start;
  const lastLine = startFrom.kind === "head" ? startFrom.end : end;
  const tip = startFrom.kind === "editor" ? history?.tip : startFrom.at.tip;

  useEffect(() => {
    if (startFrom.kind === "choose") return;
    let active = true;
    const request = crypto.randomUUID();
    const lines =
      startFrom.kind === "editor"
        ? { tip: null, source, start, end }
        : {
            tip: startFrom.at.tip,
            source: startFrom.at.head,
            start: startFrom.start,
            end: startFrom.end,
          };
    void call("gitSelectionHistory", session, path, lines, request).then(
      (loaded) => {
        if (!active) return;
        if (loaded.kind === "choose") {
          setStartFrom({ kind: "choose", at: loaded });
        } else {
          setResult(loaded);
        }
      },
      () => {
        if (active) setResult("error");
      },
    );
    return () => {
      active = false;
      void call("gitCommitHistoryCancel", session, request).catch(() => {});
    };
  }, [session, path, source, start, end, startFrom, attempt]);

  useLayoutEffect(() => {
    if (startFrom.kind === "head") title.current?.focus();
  }, [startFrom]);

  useLayoutEffect(() => {
    if (!selectedCommit) fullCommitButton.current?.focus();
  }, [selectedCommit]);

  return (
    <Modal title={historyTitle} close={close}>
      <section className="dialog relative flex h-[min(690px,87vh)] w-[min(940px,94vw)] min-w-0 flex-col gap-2 overflow-auto p-3 sm:p-4">
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 ref={title} tabIndex={-1} className="m-0 text-sm font-semibold">
              {historyTitle}
            </h2>
            <code className="block text-xs text-grove-dim wrap-anywhere">
              {path}
            </code>
            <div className="text-xs text-grove-dim">
              {firstLine === lastLine
                ? tr(`${firstLine} 行`, `Line ${firstLine}`)
                : tr(
                    `${firstLine}–${lastLine} 行`,
                    `Lines ${firstLine}–${lastLine}`,
                  )}
            </div>
          </div>
          <button type="button" className="shrink-0" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </header>
        {tip && (
          <div className="text-xs text-grove-dim wrap-anywhere">
            {tr("履歴の起点", "History starting point")} <code>{tip}</code>
          </div>
        )}
        {startFrom.kind === "choose" ? (
          <HeadLineSelection
            source={source}
            start={start}
            end={end}
            head={startFrom.at.head}
            onSelect={(start, end) => {
              setResult(undefined);
              setStartFrom({ kind: "head", at: startFrom.at, start, end });
            }}
          />
        ) : (
          !result && (
            <output>{tr("履歴を読み込み中…", "Loading history…")}</output>
          )
        )}
        {failure && (
          <div role="alert" className={editorError}>
            {failure}
          </div>
        )}
        {(result === "error" || result?.kind === "timeout") && (
          <button
            type="button"
            className="self-start"
            onClick={() => {
              title.current?.focus();
              setResult(undefined);
              retry((current) => current + 1);
            }}
          >
            {tr("再試行", "Retry")}
          </button>
        )}
        {startFrom.kind === "head" && !selectedCommit && (
          <button
            type="button"
            className="self-start"
            onClick={() => {
              setResult(undefined);
              setStartFrom({ kind: "choose", at: startFrom.at });
            }}
          >
            {tr("HEAD の行を選び直す", "Reselect lines at HEAD")}
          </button>
        )}
        {selectedCommit && (
          <SelectedCommit
            session={session}
            commit={selectedCommit}
            path={null}
            back={() => selectCommit(undefined)}
          />
        )}
        {history && (
          <div
            hidden={!!selectedCommit}
            className="min-h-0 flex-1 overflow-auto"
          >
            {history.shallow && (
              <p className="m-0 mb-2">
                {tr(
                  "浅いクローンのため、ローカルにある範囲の履歴を表示します。浅い履歴の境界では元の行も追加として表示されることがあります。",
                  "This is a shallow clone, so only local history is available. At the shallow boundary, existing lines may appear as additions.",
                )}
              </p>
            )}
            {history.limited && (
              <p className="m-0 mb-2">
                {tr(
                  "表示上限に達したため、履歴の一部を省略しています。",
                  "The display limit was reached, so part of the history is omitted.",
                )}
              </p>
            )}
            {history.commits.length ? (
              <ul className="m-0 divide-y divide-grove-line rounded border border-grove-line p-0">
                {history.commits.map((commit) => (
                  <SelectionHistoryEntry
                    key={commit.id}
                    commit={commit}
                    group={commitGroup}
                    openFullCommit={(button) => {
                      fullCommitButton.current = button;
                      selectCommit(commit);
                    }}
                  />
                ))}
              </ul>
            ) : (
              <output>
                {tr(
                  "取得した範囲に表示できるコミットはありません。",
                  "No commits can be shown from the history that was loaded.",
                )}
              </output>
            )}
          </div>
        )}
      </section>
    </Modal>
  );
}

function SelectionHistoryEntry({
  commit,
  group,
  openFullCommit,
}: {
  commit: SelectionCommit;
  group: string;
  openFullCommit: (button: HTMLButtonElement) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const timestamp = new Date(commit.date);
  const date = Number.isNaN(timestamp.getTime())
    ? commit.date
    : commitDate.format(timestamp);
  return (
    <li className="list-none">
      <details
        name={group}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary className="cursor-pointer px-2 py-1.5 wrap-anywhere hover:bg-grove-line/40">
          {commit.subject || tr("件名なし", "No subject")}
          <span className="flex flex-wrap gap-x-2 text-xs text-grove-dim">
            <code title={commit.id}>{commit.id.slice(0, shortIdLength)}</code>
            <span>{commit.author}</span>
            {commit.authorEmail && <span>{commit.authorEmail}</span>}
            <time dateTime={commit.date}>{date}</time>
          </span>
        </summary>
        {expanded && (
          <div className="px-2 pb-2">
            {commit.patch === null ? (
              <p>
                {tr(
                  "この差分には UTF-8 のテキストとして表示できない内容があります。",
                  "This patch contains data that cannot be displayed as UTF-8 text.",
                )}
              </p>
            ) : commit.patch ? (
              <SelectionPatch patch={commit.patch} />
            ) : (
              <p className="m-0">
                {tr(
                  "このコミットには選択範囲の差分がありません。マージコミットなどでは Git が行範囲の差分を省くことがあります。",
                  "This commit has no patch for the selection. Git may omit line-range patches for commits such as merges.",
                )}
              </p>
            )}
            <button
              type="button"
              className="mt-2"
              onClick={(event) => openFullCommit(event.currentTarget)}
            >
              {tr("コミット全体を開く", "Open full commit")}
            </button>
          </div>
        )}
      </details>
    </li>
  );
}

// A bounded Git response can still contain hundreds of thousands of one-character rows.
const PATCH_PAGE_LINES = 500;

function patchPages(patch: string) {
  const pages = [{ start: 0, inHunk: false }];
  let inHunk = false;
  for (let start = 0, count = 0; start < patch.length; count++) {
    if (count && count % PATCH_PAGE_LINES === 0) pages.push({ start, inHunk });
    if (patch.startsWith("diff --git ", start)) inHunk = false;
    if (patch.startsWith("@@ ", start)) inHunk = true;
    const next = patch.indexOf("\n", start);
    if (next < 0) break;
    start = next + 1;
  }
  return pages;
}

function SelectionPatch({ patch }: { patch: string }) {
  const pages = useMemo(() => patchPages(patch), [patch]);
  const [page, setPage] = useState(0);
  const { start, inHunk: continuation } = pages[page];
  const section = patch
    .slice(start, pages[page + 1]?.start)
    .replace(/\n$/u, "");
  let inHunk = continuation;
  const lines = [];
  for (const [index, line] of section.split("\n").entries()) {
    if (line.startsWith("diff --git ")) inHunk = false;
    if (line.startsWith("@@ ")) inHunk = true;
    let color = "text-grove-dim";
    if (inHunk && line.startsWith("+")) color = "bg-[#1b3023] text-[#bdedc5]";
    if (inHunk && line.startsWith("-")) color = "bg-[#35201f] text-[#ffbeb8]";
    lines.push(
      <span key={index} className={`block min-w-max px-2 ${color}`}>
        {line || " "}
      </span>,
    );
  }
  return (
    <section aria-label={tr("選択範囲の差分", "Changes in selection")}>
      {pages.length > 1 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {tr("差分の前のページ", "Previous patch page")}
          </button>
          <output>
            {page + 1} / {pages.length}
          </output>
          <button
            type="button"
            disabled={page + 1 === pages.length}
            onClick={() => setPage(page + 1)}
          >
            {tr("差分の次のページ", "Next patch page")}
          </button>
        </div>
      )}
      <pre
        key={page}
        className="m-0 max-h-64 overflow-auto rounded border border-grove-line bg-grove-dark text-xs"
      >
        {lines}
      </pre>
    </section>
  );
}
