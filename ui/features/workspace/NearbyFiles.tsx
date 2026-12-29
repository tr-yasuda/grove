import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { FileCode2, Folder } from "../../shared/icons.ts";
import { english, ja, tr } from "../../shared/ja.ts";
import { isCompositionKey, nearbyFiles } from "../settings/keyboard.ts";
import { directoryEntries, parentDirectory } from "./filePaths.ts";

const parentEntry = "../";
const FILES_PER_PAGE = 80;
const formatCount = new Intl.NumberFormat(english ? "en" : "ja");

function composingButtonKey(event: KeyboardEvent<HTMLButtonElement>) {
  if (!isCompositionKey(event.nativeEvent)) return false;
  if (event.key === "Enter" || event.key === " " || event.key === "Escape")
    event.preventDefault();
  return true;
}

export function NearbyFiles({
  session,
  current,
  files,
  checking,
  open,
  close,
}: {
  session?: { name: string; cwd: string };
  current?: string;
  files?: string[];
  checking?: boolean;
  open: (path: string) => void;
  close: () => void;
}) {
  const [{ directory, cursorName }, setLocation] = useState<{
    directory: string;
    cursorName?: string;
  }>(() => ({ directory: parentDirectory(current ?? "") }));
  const { entries, indexes } = useMemo(() => {
    const children = directoryEntries(files ?? [], directory);
    const entries = directory && files ? [parentEntry, ...children] : children;
    return {
      entries,
      indexes: new Map(entries.map((name, index) => [name, index])),
    };
  }, [files, directory]);
  const currentName =
    current && parentDirectory(current) === directory
      ? current.slice(directory.length)
      : undefined;
  const fallbackIndex = directory && entries.length > 1 ? 1 : 0;
  const cursorIndex =
    (cursorName === undefined ? undefined : indexes.get(cursorName)) ??
    (currentName === undefined ? undefined : indexes.get(currentName)) ??
    fallbackIndex;
  const pageStart = Math.floor(cursorIndex / FILES_PER_PAGE) * FILES_PER_PAGE;
  const pageEnd = Math.min(pageStart + FILES_PER_PAGE, entries.length);
  const lastFocused = useRef<HTMLButtonElement | null>(null);
  const cursorButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusRequested = useRef(false);
  const focusOnArrival = useRef(!files);

  useLayoutEffect(() => {
    const previous = lastFocused.current;
    const active = document.activeElement;
    const focusedControlUnavailable =
      previous &&
      (!previous.isConnected || previous.disabled) &&
      (active === document.body || active === previous);
    if (focusRequested.current || focusedControlUnavailable) {
      focusRequested.current = false;
      (cursorButton.current ?? closeButton.current)?.focus();
    }
    if (focusOnArrival.current && files) {
      focusOnArrival.current = false;
      if (document.activeElement === closeButton.current)
        cursorButton.current?.focus();
    }
  }, [directory, entries, cursorIndex, files]);

  function recordFocus(event: FocusEvent<HTMLButtonElement>) {
    lastFocused.current = event.currentTarget;
  }

  function showFolder(path: string, preferred?: string) {
    focusRequested.current = true;
    setLocation({ directory: path, cursorName: preferred });
  }

  function goUp() {
    const parent = parentDirectory(directory.slice(0, -1));
    showFolder(parent, directory.slice(parent.length));
  }

  function move(index: number) {
    const next = Math.max(0, Math.min(index, entries.length - 1));
    if (next === cursorIndex) return;
    focusRequested.current = true;
    setLocation({ directory, cursorName: entries[next] });
  }

  function navigate(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
    folder?: string,
  ) {
    if (
      composingButtonKey(event) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    switch (event.key) {
      case "ArrowUp":
        move(index - 1);
        break;
      case "ArrowDown":
        move(index + 1);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(entries.length - 1);
        break;
      case "PageUp":
        move(index - FILES_PER_PAGE);
        break;
      case "PageDown":
        move(index + FILES_PER_PAGE);
        break;
      case "ArrowLeft":
        if (directory) goUp();
        break;
      case "ArrowRight":
        if (folder) showFolder(folder);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  function keepCloseFocus() {
    focusOnArrival.current = false;
  }

  let message;
  if (!session)
    message = tr("セッションを選んでください。", "Choose a session.");
  else if (!files)
    message = checking
      ? tr("ファイル一覧を確認中…", "Checking the file list…")
      : tr(
          "ファイル一覧を取得できませんでした。閉じて変更を再読み込みしてください。",
          "Couldn't get the file list. Close this dialog and refresh changes.",
        );
  else if (entries.length === 0 || (directory && entries.length === 1))
    message = tr(
      "このフォルダーに表示できるファイルはありません。",
      "No files to show in this folder.",
    );

  return (
    <section className="palette flex flex-col">
      <header className="grid shrink-0 gap-1 border-b border-grove-line px-4 py-3">
        <h3 className="m-0 text-sm font-medium">{ja(nearbyFiles)}</h3>
        {session && (
          <>
            <div className="ellipsis" title={session.name}>
              {session.name}
            </div>
            <div
              className="ellipsis text-left font-mono text-xs text-grove-dim [direction:rtl]"
              title={session.cwd}
            >
              <bdi dir="ltr">{session.cwd}</bdi>
            </div>
            <div className="max-h-[12vh] overflow-auto wrap-anywhere font-mono text-xs whitespace-pre-wrap">
              {directory || "."}
            </div>
          </>
        )}
      </header>
      {entries.length > 0 && (
        <ul className="results m-0 min-h-0 list-none overflow-y-auto">
          {entries.slice(pageStart, pageEnd).map((name, offset) => {
            const index = pageStart + offset;
            const path = directory + name;
            const isParent = name === parentEntry;
            const isFolder = name.endsWith("/");
            const isCurrent = !isFolder && path === current;
            const label = isParent
              ? tr("親フォルダーに戻る", "Go up one folder")
              : isFolder
                ? `${tr("フォルダー", "Folder")} ${path}`
                : path;
            const isCursor = index === cursorIndex;
            return (
              <li
                key={path}
                aria-posinset={index + 1}
                aria-setsize={entries.length}
              >
                <button
                  type="button"
                  aria-label={label}
                  aria-current={isCurrent ? "true" : undefined}
                  data-dialog-initial-focus={isCursor ? "" : undefined}
                  ref={isCursor ? cursorButton : undefined}
                  tabIndex={isCursor ? 0 : -1}
                  className={isCurrent ? "items-start selected" : "items-start"}
                  onFocus={(event) => {
                    recordFocus(event);
                    if (cursorName !== name)
                      setLocation({ directory, cursorName: name });
                  }}
                  onClick={() => {
                    if (isParent) goUp();
                    else if (isFolder) showFolder(path);
                    else open(path);
                  }}
                  onKeyDown={(event) =>
                    navigate(
                      event,
                      index,
                      isFolder && !isParent ? path : undefined,
                    )
                  }
                >
                  {isFolder ? (
                    <Folder aria-hidden="true" className="mt-0.5 shrink-0" />
                  ) : (
                    <FileCode2 aria-hidden="true" className="mt-0.5 shrink-0" />
                  )}
                  <span className="min-w-0 wrap-anywhere font-mono whitespace-pre-wrap">
                    {isParent ? label : name}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {message && (
        <output className="block px-4 py-3 text-sm text-grove-dim">
          {message}
        </output>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-grove-line px-3 py-2">
        {entries.length > FILES_PER_PAGE && (
          <>
            <span className="px-1 text-xs text-grove-dim" aria-live="polite">
              {formatCount.format(pageStart + 1)}–{formatCount.format(pageEnd)}{" "}
              / {formatCount.format(entries.length)}
              {tr(" 件", "")}
            </span>
            <button
              type="button"
              disabled={pageStart === 0}
              onFocus={recordFocus}
              onKeyDown={composingButtonKey}
              onClick={() => move(pageStart - FILES_PER_PAGE)}
            >
              {tr("前のページ", "Previous page")}
            </button>
            <button
              type="button"
              disabled={pageEnd === entries.length}
              onFocus={recordFocus}
              onKeyDown={composingButtonKey}
              onClick={() => move(pageEnd)}
            >
              {tr("次のページ", "Next page")}
            </button>
          </>
        )}
        <button
          type="button"
          className="ml-auto"
          ref={closeButton}
          onBlur={keepCloseFocus}
          onPointerDown={keepCloseFocus}
          onKeyDown={(event) => {
            if (composingButtonKey(event)) return;
            if (event.key === "Enter" || event.key === " ") keepCloseFocus();
          }}
          onClick={close}
        >
          {tr("閉じる", "Close")}
        </button>
      </div>
    </section>
  );
}
