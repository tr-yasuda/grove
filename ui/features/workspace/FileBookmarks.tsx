import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  BookmarkFilled,
  ChevronDown,
  ChevronRight,
  FileCode2,
  RemoveBookmark,
} from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { sessionBookmarks } from "./bookmarkStorage.ts";

type Props = {
  session: string;
  current?: string;
  availableFiles?: string[];
  checkingFiles: boolean;
  open: (path: string) => void;
  reportBackgroundFailure: (path: string, adding: boolean) => void;
};

export function FileBookmarks({
  session,
  current,
  availableFiles,
  checkingFiles,
  open,
  reportBackgroundFailure,
}: Props) {
  const listId = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const [paths, setPaths] = useState<string[]>();
  const [expanded, setExpanded] = useState<boolean>();
  const [attempt, retryLoad] = useState(0);
  const [failure, setFailure] = useState<"load" | "save">();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    void sessionBookmarks(session).then(
      (paths) => {
        if (live) setPaths(paths);
      },
      () => {
        if (live) setFailure("load");
      },
    );
    return () => {
      live = false;
    };
  }, [session, attempt]);

  const missingPaths = useMemo(() => {
    if (!availableFiles || !paths?.length) return;
    const missing = new Set(paths);
    for (const path of availableFiles) {
      missing.delete(path);
      if (!missing.size) break;
    }
    return missing;
  }, [availableFiles, paths]);
  const showing = expanded ?? !!paths?.length;
  const marked = !!current && !!paths?.includes(current);
  const title = tr("ブックマーク", "Bookmarks");
  const add = tr("ブックマークに追加", "Add bookmark");
  const remove = tr("ブックマークを解除", "Remove bookmark");
  const currentAction = current
    ? `${marked ? tr("開いているファイルのブックマークを解除", "Remove current file bookmark") : add} · ${current}`
    : tr(
        "ファイルを開くとブックマークに追加できます",
        "Open a file to bookmark it",
      );

  async function change(
    path: string,
    add: boolean,
    removeButton?: HTMLButtonElement,
  ) {
    if (saving || !paths) return;
    setSaving(true);
    setFailure(undefined);
    try {
      const saved = await sessionBookmarks(session, { path, add });
      if (removeButton === document.activeElement) disclosure.current?.focus();
      setPaths(saved);
      if (add || !saved.length) setExpanded(add);
    } catch {
      if (disclosure.current) setFailure("save");
      else reportBackgroundFailure(path, add);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label={title}
      className="flex min-h-0 shrink-0 flex-col border-b border-[var(--line)] px-[7px] py-1"
    >
      <div className="flex min-w-0 items-center justify-between">
        <button
          type="button"
          className="min-w-0 flex-1 text-xs"
          ref={disclosure}
          data-pane-entry
          aria-expanded={showing}
          aria-controls={listId}
          onClick={() => setExpanded(!showing)}
        >
          {showing ? (
            <ChevronDown aria-hidden="true" />
          ) : (
            <ChevronRight aria-hidden="true" />
          )}
          <span className="truncate">{title}</span>
          {!!paths?.length && <small>{paths.length}</small>}
        </button>
        <button
          type="button"
          aria-label={currentAction}
          title={currentAction}
          className={marked ? "selected" : ""}
          disabled={
            !current ||
            !paths ||
            (!marked && !availableFiles?.includes(current))
          }
          aria-disabled={saving || undefined}
          onClick={() => {
            if (current) void change(current, !marked);
          }}
        >
          {marked ? (
            <BookmarkFilled aria-hidden="true" />
          ) : (
            <Bookmark aria-hidden="true" />
          )}
        </button>
      </div>
      {failure === "load" && (
        <div className="flex flex-wrap items-start gap-x-1 px-2 text-xs">
          <span role="alert" className="text-amber-300">
            {tr("ブックマークを読み込めません。", "Couldn't load bookmarks.")}
          </span>
          <button
            type="button"
            className="px-0 underline"
            onClick={() => {
              disclosure.current?.focus();
              setFailure(undefined);
              retryLoad((attempt) => attempt + 1);
            }}
          >
            {tr("再試行", "Retry")}
          </button>
        </div>
      )}
      {failure === "save" && (
        <p role="alert" className="m-0 px-2 py-1 text-xs text-amber-300">
          {tr(
            "ブックマークを保存できませんでした。もう一度操作してください。",
            "Couldn't save bookmarks. Try the action again.",
          )}
        </p>
      )}
      {showing && !!paths?.length && !availableFiles && (
        <output className="m-0 px-2 py-1 text-xs text-[var(--dim)]">
          {checkingFiles
            ? tr("ファイル一覧を確認中です。", "Checking the file list…")
            : tr(
                "ファイル一覧を確認できませんでした。「変更を再読み込み」を押してください。",
                "Couldn't check the file list. Use Refresh changes to try again.",
              )}
        </output>
      )}
      <ul
        id={listId}
        hidden={!showing}
        className="m-0 max-h-32 list-none overflow-auto px-0.5"
      >
        {paths?.length === 0 && (
          <li className="px-2 py-1 text-xs text-[var(--dim)]">
            {tr("ブックマークはありません。", "No bookmarks yet.")}
          </li>
        )}
        {paths?.map((path) => {
          const directoryEnd = path.lastIndexOf("/") + 1;
          const missing = missingPaths?.has(path);
          const missingLabel = tr(
            "ファイル一覧にありません",
            "Missing from file list",
          );
          const label = missing ? `${path} · ${missingLabel}` : path;
          return (
            <li key={path} className="flex min-w-0 items-center">
              <button
                type="button"
                className={`min-w-0 flex-1 font-mono text-[12px] leading-tight disabled:text-[var(--dim)] disabled:opacity-100 ${current === path ? "selected" : ""}`}
                aria-label={label}
                aria-current={current === path ? "true" : undefined}
                title={label}
                disabled={!availableFiles || missing}
                onClick={() => open(path)}
              >
                <FileCode2 aria-hidden="true" />
                <span className="grid min-w-0">
                  <span className="truncate">{path.slice(directoryEnd)}</span>
                  {directoryEnd > 0 && (
                    <small className="truncate">
                      {path.slice(0, directoryEnd)}
                    </small>
                  )}
                  {missing && (
                    <small className="truncate">{missingLabel}</small>
                  )}
                </span>
              </button>
              <button
                type="button"
                aria-label={`${remove} · ${path}`}
                title={remove}
                aria-disabled={saving || undefined}
                onClick={(event) =>
                  void change(path, false, event.currentTarget)
                }
              >
                <RemoveBookmark aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
