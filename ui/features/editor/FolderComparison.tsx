import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type {
  ComparisonMode,
  FolderResult,
  FolderRow,
} from "../../../src/modules/folderComparison/contract.ts";
import { call } from "../../shared/bridge.ts";
import { ja, tr } from "../../shared/ja.ts";
import { Modal } from "../../shared/Modal.tsx";
import { isCompositionKey } from "../settings/keyboard.ts";
import { shownStatus, statusLabel } from "./folderComparisonLabels.ts";
import { ComparisonFile } from "./FolderComparisonFile.tsx";
import { editorError } from "./editorStyles.ts";

const resultsPerPage = 100;
const modeLabels: Record<ComparisonMode, string> = {
  bytes: tr("バイト単位の内容", "File bytes"),
  text: tr(
    "UTF-8 の本文（BOM と改行形式を無視）",
    "UTF-8 text (ignore BOM and line endings)",
  ),
  size: tr("ファイルサイズ", "File size"),
  modified: tr("ファイルサイズと更新日時", "File size and modification time"),
};

function closeSession(session: string) {
  void call("closeFolderComparison", session).catch(() => {});
}

export function FolderComparison({ onClose }: { onClose: () => void }) {
  const title = ja("Compare folders");
  const activeSession = useRef<string | undefined>(undefined);
  const choosing = useRef<string | undefined>(undefined);
  const request = useRef<symbol | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<{
    session: string;
    result: FolderResult;
  }>();
  const result = snapshot?.result;
  const [pending, setPending] = useState<"choosing" | "refreshing">();
  const [error, setError] = useState(false);
  const [swapped, setSwapped] = useState(false);

  function releaseSession() {
    const session = activeSession.current;
    activeSession.current = undefined;
    request.current = undefined;
    if (session) closeSession(session);
    if (choosing.current) closeSession(choosing.current);
    choosing.current = undefined;
  }

  useLayoutEffect(() => releaseSession, []);

  async function chooseFolders() {
    if (request.current) return;
    const session = crypto.randomUUID();
    const operation = Symbol();
    choosing.current = session;
    request.current = operation;
    setPending("choosing");
    try {
      const comparison = await call("chooseComparisonFolders", session);
      if (request.current !== operation) return;
      if (comparison) {
        if (activeSession.current) closeSession(activeSession.current);
        activeSession.current = session;
        setSwapped(false);
        setError(false);
        setSnapshot({ session, result: comparison });
      } else closeSession(session);
    } catch {
      if (request.current !== operation) return;
      closeSession(session);
      setError(true);
    } finally {
      if (request.current === operation) {
        choosing.current = undefined;
        request.current = undefined;
        setPending(undefined);
      }
    }
  }

  async function refresh(mode: ComparisonMode) {
    const session = activeSession.current;
    if (!session || request.current) return;
    const operation = Symbol();
    request.current = operation;
    setPending("refreshing");
    setError(false);
    try {
      const comparison = await call("refreshComparisonFolders", session, mode);
      if (request.current === operation)
        setSnapshot({ session, result: comparison });
    } catch {
      if (request.current === operation) setError(true);
    } finally {
      if (request.current === operation) {
        request.current = undefined;
        setPending(undefined);
      }
    }
  }

  function close() {
    releaseSession();
    onClose();
  }

  const onRefresh = (mode: ComparisonMode) => void refresh(mode);

  return (
    <Modal title={title} close={close} showOperationNotice={false}>
      <section
        className={`relative flex max-h-[89vh] overflow-auto flex-col gap-2 rounded border border-grove-line bg-grove-panel p-3 ${result ? "h-[min(780px,89vh)] w-[min(1280px,94vw)]" : "w-[min(560px,94vw)]"}`}
      >
        <header className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">{title}</h2>
          {result && (
            <button
              type="button"
              className="ms-auto"
              disabled={!!pending}
              onClick={() => void chooseFolders()}
            >
              {tr("フォルダーを選び直す", "Choose other folders")}
            </button>
          )}
          <button type="button" onClick={close}>
            {pending
              ? tr("比較を中止して閉じる", "Cancel and close comparison")
              : tr("比較を閉じる", "Close comparison")}
          </button>
        </header>
        {pending && (
          <output className="text-grove-dim">
            {pending === "choosing"
              ? tr(
                  "フォルダーを選択して比較しています…",
                  "Choosing and comparing folders…",
                )
              : tr("フォルダーを比較しています…", "Comparing folders…")}
          </output>
        )}
        {error && (
          <p role="alert" className={editorError}>
            {result
              ? tr(
                  "更新できなかったため、前回の一覧を表示しています。再読み込みするか、フォルダーを選び直してください。",
                  "Showing the previous results because the update failed. Reload or choose other folders.",
                )
              : tr(
                  "フォルダーを比較できませんでした。選択し直してください。",
                  "Could not compare the folders. Select the folders again.",
                )}
          </p>
        )}
        {result ? (
          <ComparisonResults
            key={snapshot.session}
            result={result}
            session={!error ? snapshot?.session : undefined}
            swapped={swapped}
            swap={() => setSwapped(!swapped)}
            refresh={onRefresh}
            busy={!!pending}
          />
        ) : (
          <button
            type="button"
            data-dialog-initial-focus
            aria-disabled={!!pending}
            onClick={() => void chooseFolders()}
          >
            {tr("フォルダーを選択して比較", "Choose folders and compare")}
          </button>
        )}
      </section>
    </Modal>
  );
}

function pathFilter(query: string) {
  const pattern = query.trim().toLowerCase();
  if (!pattern.includes("*"))
    return (path: string) => path.toLowerCase().includes(pattern);
  const pieces = pattern.split("*");
  const prefix = pieces.shift() ?? "";
  const suffix = pieces.pop() ?? "";
  return (path: string) => {
    const name = path.toLowerCase();
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) return false;
    let start = prefix.length;
    for (const piece of pieces) {
      const position = name.indexOf(piece, start);
      if (position < 0) return false;
      start = position + piece.length;
    }
    return start <= name.length - suffix.length;
  };
}

function ComparisonResults({
  result,
  session,
  swapped,
  swap,
  refresh,
  busy,
}: {
  result: FolderResult;
  session: string | undefined;
  swapped: boolean;
  swap: () => void;
  refresh: (mode: ComparisonMode) => void;
  busy: boolean;
}) {
  const filter = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const restoreListFocus = useRef(false);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"changes" | "all" | FolderRow["status"]>(
    "changes",
  );
  const [page, setPage] = useState(0);
  const [selectedPath, setSelectedPath] = useState<string>();
  const [activePath, setActivePath] = useState<string>();
  const [showDetails, setShowDetails] = useState(false);
  const filtered = useMemo(() => {
    const matches = pathFilter(query);
    return result.rows.filter((row) => {
      const displayed = shownStatus(row.status, swapped);
      const matchesStatus =
        status === "all" ||
        (status === "changes" ? displayed !== "same" : displayed === status);
      return matchesStatus && matches(row.path);
    });
  }, [query, result, status, swapped]);
  const lastPage = Math.max(0, Math.ceil(filtered.length / resultsPerPage) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * resultsPerPage;
  const currentRows = filtered.slice(start, start + resultsPerPage);
  const selected = currentRows.find((row) => row.path === selectedPath);
  const activeIndex = Math.max(
    0,
    currentRows.findIndex((row) => row.path === activePath),
  );
  const active = currentRows[activeIndex];
  const detailOpen = showDetails && !!selected;
  useLayoutEffect(() => filter.current?.focus(), []);
  useLayoutEffect(() => {
    if (
      detailOpen &&
      document.activeElement === list.current &&
      window.matchMedia?.("(max-width: 760px)").matches
    )
      detailHeading.current?.focus();
  }, [detailOpen, selectedPath]);
  useLayoutEffect(() => {
    if (!detailOpen && restoreListFocus.current) {
      restoreListFocus.current = false;
      list.current?.focus();
    }
  }, [detailOpen]);

  function openRow(row: FolderRow) {
    if (busy) return;
    setActivePath(row.path);
    setSelectedPath(row.path);
    setShowDetails(true);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (isCompositionKey(event.nativeEvent) || !active) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openRow(active);
      return;
    }
    const indices: Record<string, number> = {
      ArrowDown: Math.min(activeIndex + 1, currentRows.length - 1),
      ArrowUp: Math.max(activeIndex - 1, 0),
      Home: 0,
      End: currentRows.length - 1,
    };
    const next = currentRows[indices[event.key] ?? -1];
    if (!next) return;
    event.preventDefault();
    setActivePath(next.path);
    document
      .getElementById(`${listId}-${next.id}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }

  function returnToList() {
    restoreListFocus.current = true;
    setShowDetails(false);
  }

  return (
    <>
      <dl className="m-0 grid min-h-0 grid-cols-2 gap-2 overflow-y-auto max-[550px]:grid-cols-1">
        <div className="min-w-0">
          <dt>{tr("左のフォルダー", "Left folder")}</dt>
          <dd className="m-0 wrap-anywhere text-grove-dim">
            <bdi dir="ltr">{swapped ? result.right : result.left}</bdi>
          </dd>
        </div>
        <div className="min-w-0">
          <dt>{tr("右のフォルダー", "Right folder")}</dt>
          <dd className="m-0 wrap-anywhere text-grove-dim">
            <bdi dir="ltr">{swapped ? result.left : result.right}</bdi>
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-col">
          {tr("比較基準", "Compare by")}
          <select
            className="max-w-full"
            value={result.mode}
            aria-disabled={busy}
            onChange={(event) =>
              refresh(event.currentTarget.value as ComparisonMode)
            }
          >
            {Object.entries(modeLabels).map(([mode, label]) => (
              <option key={mode} value={mode}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={swap}>
          {tr("左右を入れ替え", "Swap sides")}
        </button>
        <button
          type="button"
          aria-disabled={busy}
          onClick={() => refresh(result.mode)}
        >
          {tr("比較を再読み込み", "Reload comparison")}
        </button>
      </div>
      {result.incomplete && (
        <p role="alert" className={editorError}>
          {tr(
            "未検査の項目があります。表示された結果だけでは、フォルダー全体の一致は確認できません。",
            "Some entries were not checked. The displayed results cannot confirm that the folders match.",
          )}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 basis-40 flex-col">
          {tr("相対パスで絞り込む", "Filter relative paths")}
          <input
            ref={filter}
            placeholder="src/*.ts"
            value={query}
            onChange={(event) => {
              setShowDetails(false);
              setQuery(event.currentTarget.value);
              setPage(0);
            }}
          />
        </label>
        <label className="flex min-w-0 flex-col">
          {tr("表示する状態", "Show status")}
          <select
            className="max-w-full"
            value={status}
            onChange={(event) => {
              setShowDetails(false);
              setStatus(event.currentTarget.value as typeof status);
              setPage(0);
            }}
          >
            <option value="changes">
              {tr("差分と比較不能", "Differences and unavailable")}
            </option>
            <option value="all">{tr("すべて", "All")}</option>
            {(
              ["left", "right", "different", "same", "unavailable"] as const
            ).map((entry) => (
              <option key={entry} value={entry}>
                {statusLabel(entry, result.mode)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <output className="text-grove-dim">
          {filtered.length
            ? tr(
                `表示 ${start + 1}–${start + currentRows.length}件 / 絞り込み結果 ${filtered.length}件 / 取得 ${result.rows.length}件`,
                `Showing ${start + 1}–${start + currentRows.length} of ${filtered.length} filtered results (${result.rows.length} found)`,
              )
            : tr(
                "表示条件に合う項目はありません。",
                "No entries match the filters.",
              )}
        </output>
        {lastPage > 0 && (
          <>
            <button
              type="button"
              aria-disabled={currentPage === 0}
              onClick={() => setPage(Math.max(0, currentPage - 1))}
            >
              {tr("前のページ", "Previous page")}
            </button>
            <button
              type="button"
              aria-disabled={currentPage === lastPage}
              onClick={() => setPage(Math.min(lastPage, currentPage + 1))}
            >
              {tr("次のページ", "Next page")}
            </button>
          </>
        )}
      </div>
      <div className="grid min-h-48 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2 max-[760px]:grid-cols-1">
        <div
          ref={list}
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Native options cannot display a path and its comparison status in separate columns.
          role="listbox"
          tabIndex={0}
          aria-label={tr("比較結果", "Comparison results")}
          aria-busy={busy}
          aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
          onKeyDown={navigate}
          className={`min-h-0 overflow-auto rounded border border-grove-line ${detailOpen ? "max-[760px]:hidden" : ""}`}
        >
          {currentRows.map((row) => (
            <button
              id={`${listId}-${row.id}`}
              key={row.id}
              type="button"
              tabIndex={-1}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- The option includes separately styled path and status text.
              role="option"
              aria-selected={selected?.id === row.id}
              onClick={() => {
                list.current?.focus();
                openRow(row);
              }}
              className={`flex w-full flex-wrap items-baseline justify-between gap-x-2 px-2 text-start ${active?.id === row.id ? "border-s-2 border-grove-green" : ""}`}
            >
              <bdi dir="ltr" className="min-w-0 wrap-anywhere">
                {row.path}
              </bdi>
              <span className="text-grove-dim">
                {statusLabel(shownStatus(row.status, swapped), result.mode)}
              </span>
            </button>
          ))}
        </div>
        <section
          className={`flex min-h-0 min-w-0 flex-col gap-2 overflow-auto ${detailOpen ? "" : "max-[760px]:hidden"}`}
        >
          {selected ? (
            <>
              <button
                className="self-start min-[761px]:hidden"
                type="button"
                onClick={returnToList}
              >
                {tr("比較結果の一覧へ戻る", "Back to comparison results")}
              </button>
              <h3
                ref={detailHeading}
                tabIndex={-1}
                className="m-0 text-sm font-semibold wrap-anywhere"
              >
                <bdi dir="ltr">{selected.path}</bdi>
              </h3>
              {selected.directory ? (
                <p>
                  {shownStatus(selected.status, swapped) === "left"
                    ? tr(
                        "左にのみあるフォルダーです。",
                        "This folder exists only on the left.",
                      )
                    : tr(
                        "右にのみあるフォルダーです。",
                        "This folder exists only on the right.",
                      )}
                </p>
              ) : (
                session &&
                !busy && (
                  <ComparisonFile
                    key={`${result.revision}:${selected.id}`}
                    session={session}
                    revision={result.revision}
                    row={selected}
                    mode={result.mode}
                    swapped={swapped}
                  />
                )
              )}
            </>
          ) : (
            <p className="text-grove-dim">
              {tr(
                "一覧からファイルを選択してください。",
                "Select a file from the results.",
              )}
            </p>
          )}
        </section>
      </div>
      <small className="text-grove-dim">
        {tr(".git は比較の対象外です。", ".git is excluded from comparison.")}
      </small>
    </>
  );
}
