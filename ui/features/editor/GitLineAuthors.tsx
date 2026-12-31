import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { call } from "../../shared/bridge.ts";
import { english, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { SelectedCommit } from "../review/GitCommitHistory.tsx";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorError } from "./editorStyles.ts";

export const gitLineAuthorsTitle = tr("行ごとの変更者", "Line authors");

type Authors = Extract<
  Awaited<ReturnType<typeof call<"gitLineAuthors">>>,
  { kind: "authors" }
>;

type CommitOrigin = Extract<
  Authors["rows"][number]["origin"],
  { kind: "commit" }
>;
type RevisionLine = { path: string; tip: string; line: number };
type Load = {
  path: string;
  tip: string | null;
  line: number;
  back: RevisionLine[];
};
type Issue = {
  kind: "missing" | "unsupported" | "empty" | "range" | "error" | "stopped";
  request: Load;
};
const maxLinePreviewCodeUnits = 2_000;
const maxAuthorPreviewCodeUnits = 96;
const maxSubjectPreviewCodeUnits = 160;
const authorDate = new Intl.DateTimeFormat(english ? "en-GB" : "ja-JP", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function GitLineAuthors({
  session,
  path,
  source,
  line,
  close,
}: {
  session: string;
  path: string;
  source: string;
  line: number;
  close: () => void;
}) {
  const [request, setRequest] = useState<Load | undefined>({
    path,
    tip: null,
    line,
    back: [],
  });
  const [view, setView] = useState<{
    path: string;
    page: Authors;
    back: RevisionLine[];
  }>();
  const page = view?.page;
  const [selectedLine, selectLine] = useState(line);
  const [lineInput, setLineInput] = useState(String(line));
  const [differentEditorTip, setDifferentEditorTip] = useState<string>();
  const selectedButton = useRef<HTMLButtonElement>(null);
  const compareButton = useRef<HTMLButtonElement>(null);
  const restoreCompareFocus = useRef(false);
  const [comparison, compare] = useState<CommitOrigin>();
  const [issue, setIssue] = useState<Issue>();
  const cancelRequest = useRef<() => void>(undefined);
  const stopButton = useRef<HTMLButtonElement>(null);
  const issueButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  function select(number: number) {
    selectLine(number);
    setLineInput(String(number));
  }

  useEffect(() => {
    if (!request) return;
    let pending = true;
    const id = crypto.randomUUID();
    function cancel() {
      if (!pending) return;
      pending = false;
      void call("gitCommitHistoryCancel", session, id).catch(() => {});
    }
    cancelRequest.current = cancel;
    const selection =
      request.tip === null
        ? { tip: null, source, line: request.line }
        : { tip: request.tip, source: null, line: request.line };
    void call("gitLineAuthors", session, request.path, selection, id).then(
      (result) => {
        if (!pending) return;
        pending = false;
        if (result.kind === "authors") {
          setView({ path: request.path, page: result, back: request.back });
          if (request.tip === null)
            setDifferentEditorTip(result.changed ? result.tip : undefined);
          select(result.changed ? 1 : request.line);
        } else setIssue({ kind: result.kind, request });
        setRequest(undefined);
      },
      () => {
        if (!pending) return;
        pending = false;
        setIssue({ kind: "error", request });
        setRequest(undefined);
      },
    );
    return () => {
      cancel();
      cancelRequest.current = undefined;
    };
  }, [session, request, source]);

  useLayoutEffect(() => {
    if (comparison) return;
    selectedButton.current?.scrollIntoView?.({ block: "nearest" });
    if (restoreCompareFocus.current) {
      restoreCompareFocus.current = false;
      compareButton.current?.focus();
    } else selectedButton.current?.focus({ preventScroll: true });
  }, [page, selectedLine, comparison]);

  useLayoutEffect(() => {
    if (request) stopButton.current?.focus();
    else if (issue)
      (
        issueButton.current ??
        selectedButton.current ??
        closeButton.current
      )?.focus();
  }, [request, issue]);

  function load(next: Load) {
    setIssue(undefined);
    setRequest(next);
  }

  const origin = page?.rows[selectedLine - page.first]?.origin;
  const lineNumber = Number(lineInput);
  const validLine =
    /^\d+$/u.test(lineInput) &&
    lineNumber >= 1 &&
    !!page &&
    lineNumber <= page.total;

  const prior = view?.back.at(-1);
  function moveToLine(number: number) {
    if (!page || !view || request) return;
    if (number >= page.first && number < page.first + page.rows.length) {
      setIssue(undefined);
      select(number);
      selectedButton.current?.focus();
    } else
      load({
        path: view.path,
        tip: page.tip,
        line: number,
        back: view.back,
      });
  }

  function openVersion(target: RevisionLine) {
    if (!view || request) return;
    const current = { path: view.path, tip: view.page.tip, line: selectedLine };
    load({ ...target, back: [...view.back, current] });
  }

  return (
    <Modal title={gitLineAuthorsTitle} close={close}>
      <section className="dialog flex h-[81dvh] max-h-[81dvh] w-[min(940px,94vw)] min-w-0 flex-col gap-2 overflow-y-auto p-3 sm:p-4">
        <header className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="m-0 text-sm font-semibold">{gitLineAuthorsTitle}</h2>
            <code
              className="block truncate text-xs text-grove-dim"
              title={view?.path ?? path}
            >
              {view?.path ?? path}
            </code>
          </div>
          <button
            type="button"
            ref={closeButton}
            className="shrink-0"
            onClick={close}
          >
            {tr("閉じる", "Close")}
          </button>
        </header>
        {request && (
          <div className="flex flex-wrap items-center gap-2">
            <output>
              {tr("行の履歴を読み込み中…", "Loading line history…")}
            </output>
            <button
              type="button"
              ref={stopButton}
              onClick={() => {
                cancelRequest.current?.();
                setIssue({ kind: "stopped", request });
                setRequest(undefined);
              }}
            >
              {tr("読み込みを中止", "Stop loading")}
            </button>
          </div>
        )}
        {issue && (
          <div className="flex flex-wrap items-center gap-2">
            <div role="alert" className={editorError}>
              {view && issue.request.tip && (
                <div className="wrap-anywhere">
                  {tr("読み込み先", "Requested revision")}{" "}
                  <code>
                    {issue.request.path} @ {issue.request.tip}
                  </code>
                </div>
              )}
              {issueMessage(issue.kind)}
            </div>
            {(issue.kind === "error" ||
              issue.kind === "stopped" ||
              issue.kind === "range") && (
              <button
                type="button"
                ref={issueButton}
                onClick={() =>
                  load(
                    issue.kind === "range"
                      ? { ...issue.request, line: 1 }
                      : issue.request,
                  )
                }
              >
                {issue.kind === "range"
                  ? tr("先頭を表示", "Show first line")
                  : tr("再試行", "Retry")}
              </button>
            )}
          </div>
        )}
        {comparison ? (
          <SelectedCommit
            session={session}
            commit={{
              id: comparison.commit,
              subject: previewText(
                comparison.subject,
                maxSubjectPreviewCodeUnits,
              ),
            }}
            path={comparison.unsupportedPath ? null : comparison.path}
            lineParent={comparison.previous?.commit}
            backLabel={tr("行の一覧に戻る", "Back to lines")}
            back={() => {
              restoreCompareFocus.current = true;
              compare(undefined);
            }}
          />
        ) : page && view ? (
          <>
            {prior && (
              <button
                type="button"
                className="self-start"
                disabled={!!request}
                onClick={() => load({ ...prior, back: view.back.slice(0, -1) })}
              >
                {tr("前に表示した版に戻る", "Back to previous view")}
              </button>
            )}
            <div className="text-xs text-grove-dim wrap-anywhere">
              {tr("表示中のコミット", "Displayed commit")}{" "}
              <code>{page.tip}</code>
            </div>
            {view.path === path && page.tip === differentEditorTip && (
              <p className="m-0 text-xs text-grove-dim">
                {tr(
                  "編集中の本文とコミット済みの本文が異なります。表示中の行番号はコミット済みの本文のものです。",
                  "The editor content differs from the committed content. The displayed line numbers refer to the committed content.",
                )}
              </p>
            )}
            <div className="flex flex-wrap items-end gap-2 text-xs">
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (validLine) moveToLine(lineNumber);
                }}
              >
                <label className="grid gap-1">
                  {tr("行番号", "Line number")}
                  <input
                    className="m-0 w-20"
                    inputMode="numeric"
                    value={lineInput}
                    aria-invalid={!validLine}
                    disabled={!!request}
                    onChange={(event) => setLineInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        isCompositionKey(event.nativeEvent)
                      )
                        event.preventDefault();
                    }}
                  />
                </label>
                <button type="submit" disabled={!validLine || !!request}>
                  {tr("行へ移動", "Go to line")}
                </button>
              </form>
              <button
                type="button"
                disabled={page.first === 1 || !!request}
                onClick={() => moveToLine(page.first - 1)}
              >
                {tr("前のページ", "Previous page")}
              </button>
              <button
                type="button"
                disabled={
                  page.first + page.rows.length > page.total || !!request
                }
                onClick={() => moveToLine(page.first + page.rows.length)}
              >
                {tr("次のページ", "Next page")}
              </button>
              <output className="text-grove-dim">
                {page.first}–{page.first + page.rows.length - 1} / {page.total}
              </output>
            </div>
            <LineAuthorsTable
              page={page}
              selectedLine={selectedLine}
              selectedButton={selectedButton}
              moveToLine={moveToLine}
            />
            {origin && (
              <LineOriginDetails
                origin={origin}
                current={{ path: view.path, tip: page.tip, line: selectedLine }}
                pending={!!request}
                compareButton={compareButton}
                openComparison={(commit) => {
                  setIssue(undefined);
                  compare(commit);
                }}
                openVersion={openVersion}
              />
            )}
          </>
        ) : null}
      </section>
    </Modal>
  );
}

function LineAuthorsTable({
  page,
  selectedLine,
  selectedButton,
  moveToLine,
}: {
  page: Authors;
  selectedLine: number;
  selectedButton: Ref<HTMLButtonElement>;
  moveToLine: (line: number) => void;
}) {
  return (
    <div className="min-h-16 flex-1 overflow-auto scroll-pt-8">
      <table className="w-full table-fixed border-collapse text-left text-xs">
        <thead className="sticky top-0 bg-grove-panel text-grove-dim">
          <tr>
            <th
              scope="col"
              className="w-[3.5rem] px-2 py-1 tabular-nums sm:w-16"
            >
              {tr("行", "Line")}
            </th>
            <th scope="col" className="w-[5rem] px-2 py-1 sm:w-[10rem]">
              {tr("変更者", "Author")}
            </th>
            <th scope="col" className="px-2 py-1">
              {tr("本文", "Source")}
            </th>
          </tr>
        </thead>
        <tbody>
          {page.rows.map((row, index) => {
            const number = page.first + index;
            const selected = number === selectedLine;
            const author =
              (row.origin.kind === "commit" &&
                previewText(row.origin.author, maxAuthorPreviewCodeUnits)) ||
              tr("不明", "Unknown");
            return (
              <tr key={number} className={selected ? "bg-grove-line" : ""}>
                <td className="align-top">
                  <button
                    type="button"
                    className="px-1 tabular-nums"
                    ref={selected ? selectedButton : undefined}
                    tabIndex={selected ? 0 : -1}
                    aria-label={tr(
                      `${number}行目 ${author}`,
                      `Line ${number}, ${author}`,
                    )}
                    aria-pressed={selected}
                    onClick={() => moveToLine(number)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                        return;
                      event.preventDefault();
                      const next =
                        number + (event.key === "ArrowDown" ? 1 : -1);
                      if (next >= 1 && next <= page.total) moveToLine(next);
                    }}
                  >
                    {number}
                  </button>
                </td>
                <td className="px-2 py-1 align-top">
                  <span className="block truncate" title={author}>
                    {author}
                  </span>
                </td>
                <td className="px-2 py-1 align-top">
                  <code className="whitespace-pre-wrap wrap-anywhere">
                    {previewText(row.text, maxLinePreviewCodeUnits)}
                  </code>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function LineOriginDetails({
  origin,
  current,
  pending,
  compareButton,
  openComparison,
  openVersion,
}: {
  origin: Authors["rows"][number]["origin"];
  current: RevisionLine;
  pending: boolean;
  compareButton: Ref<HTMLButtonElement>;
  openComparison: (origin: CommitOrigin) => void;
  openVersion: (target: RevisionLine) => void;
}) {
  if (origin.kind === "shallow") {
    return (
      <p className="m-0 text-xs text-grove-dim">
        {tr(
          "浅いクローンのため、この行の変更者を特定できません。",
          "This shallow clone has no author information for this line.",
        )}
      </p>
    );
  }
  const previous = origin.previous;
  const alreadyAtOrigin =
    origin.commit === current.tip &&
    origin.path === current.path &&
    origin.line === current.line;
  return (
    <section className="grid gap-1 border-t border-grove-line pt-2 text-xs wrap-anywhere">
      <h3 className="m-0 line-clamp-2 text-sm font-medium">
        {previewText(origin.subject, maxSubjectPreviewCodeUnits) ||
          tr("件名なし", "No subject")}
      </h3>
      <div className="line-clamp-2 text-grove-dim">
        {previewText(origin.author, maxAuthorPreviewCodeUnits) ||
          tr("不明", "Unknown")}
        {origin.authoredAt !== undefined && (
          <>
            {" "}
            · <time>{authorDate.format(origin.authoredAt)}</time>
          </>
        )}
        {" · "}
        <code>
          {origin.path}:{origin.line}
        </code>
      </div>
      <code className="text-grove-dim wrap-anywhere">{origin.commit}</code>
      {(origin.unsupportedPath || previous?.unsupportedPath) && (
        <p className="m-0 text-grove-dim">
          {tr(
            "旧パスを UTF-8 として読み取れない版は開けません。",
            "Revisions with old paths that cannot be read as UTF-8 are unavailable.",
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          ref={compareButton}
          disabled={pending}
          onClick={() => openComparison(origin)}
        >
          {tr("コミットの差分を開く", "Open commit changes")}
        </button>
        <button
          type="button"
          disabled={pending || alreadyAtOrigin || origin.unsupportedPath}
          onClick={() =>
            openVersion({
              path: origin.path,
              tip: origin.commit,
              line: origin.line,
            })
          }
        >
          {tr("変更時の版を開く", "Open revision that changed this line")}
        </button>
        {previous && (
          <button
            type="button"
            disabled={pending || previous.unsupportedPath}
            onClick={() =>
              openVersion({
                path: previous.path,
                tip: previous.commit,
                line: 1,
              })
            }
          >
            {tr("直前の版を開く", "Open preceding revision")}
          </button>
        )}
      </div>
    </section>
  );
}

function previewText(text: string, maxLength: number) {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}

function issueMessage(kind: Issue["kind"]) {
  switch (kind) {
    case "missing":
      return tr(
        "この版にファイルがありません。",
        "This file is absent from the revision.",
      );
    case "unsupported":
      return tr(
        "この版のファイル形式またはサイズでは、行の履歴を表示できません。",
        "This revision’s file format or size does not support line history.",
      );
    case "empty":
      return tr(
        "この版のファイルに表示する行がありません。",
        "There are no lines to display in this revision.",
      );
    case "range":
      return tr(
        "指定した行はコミット済みの本文にありません。",
        "The requested line is absent from the committed content.",
      );
    case "stopped":
      return tr(
        "行の履歴の読み込みを中止しました。",
        "Line history loading stopped.",
      );
    case "error":
      return tr(
        "行の履歴を読み込めませんでした。ローカルの Git オブジェクトを確認して再試行してください。",
        "Couldn’t load line history. Check the local Git objects and try again.",
      );
  }
}
