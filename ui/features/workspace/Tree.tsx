import { UnsupportedPaths } from "../review/UnsupportedPaths.tsx";
import { ReviewProgress, type ReviewScope } from "../review/ReviewProgress.tsx";
import { reviewState, type Viewed } from "../review/progress.ts";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { isCompositionKey } from "../settings/keyboard.ts";
import { FileBookmarks, type FileBookmarksProps } from "./FileBookmarks.tsx";
import { ROW_HEIGHT_PX, useTreeViewport } from "./useTreeViewport.ts";
import type { Change } from "../../shared/bridge.ts";
import { Check, FileCode2, Folder } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";

type Props = {
  editing: boolean;
  bookmarks?: {
    session: string;
    lineBookmarks?: FileBookmarksProps["lineBookmarks"];
    availableFiles?: string[];
    checkingFiles: boolean;
    reportBackgroundFailure: (path: string, adding: boolean) => void;
  };
  changes: Change[];
  files: string[];
  unsupportedPaths?: string[];
  current?: string;
  dir: string;
  folder: (dir: string) => void;
  view: (edit: boolean, path: string) => void;
};

const changeType: Record<string, string> = {
  A: tr("追加", "Added"),
  M: tr("変更", "Modified"),
  D: tr("削除", "Deleted"),
  R: tr("名前変更", "Renamed"),
  T: tr("種類変更", "Type changed"),
};
export function Tree(props: Props & { review?: ReviewScope }) {
  const { review, editing } = props;
  const focusRequest = useRef<string | undefined>(undefined);
  const scope = JSON.stringify([review?.session, review?.base]);
  const restoreFocus = useCallback(
    (region: HTMLElement) => {
      const requested = focusRequest.current;
      focusRequest.current = undefined;
      if (requested !== scope || document.activeElement !== document.body)
        return;
      // The new comparison can still be loading. Tab enters the list once ready.
      const row = region.querySelector<HTMLButtonElement>(
        'button[tabindex="0"]',
      );
      (row ?? region).focus();
    },
    [scope],
  );
  const unavailable = (
    <UnsupportedPaths paths={props.unsupportedPaths} review={!editing} />
  );
  if (editing)
    return (
      <div data-file-pane className="flex min-h-0 flex-1 flex-col">
        {unavailable}
        {props.bookmarks && (
          <FileBookmarks
            key={props.bookmarks.session}
            {...props.bookmarks}
            current={props.current}
            open={(path) => props.view(true, path)}
          />
        )}
        <TreeRows {...props} />
      </div>
    );
  if (!review)
    return (
      <>
        {unavailable}
        <TreeRows {...props} />
      </>
    );
  return (
    <ReviewProgress
      key={scope}
      {...review}
      from={(revision) => {
        focusRequest.current = JSON.stringify([
          review.session,
          revision || review.defaultBase,
        ]);
        review.from(revision);
      }}
      unavailableCount={props.unsupportedPaths?.length ?? 0}
      changes={props.changes}
      current={props.current}
    >
      {(changes, viewed) => (
        <>
          {unavailable}
          <TreeRows
            {...props}
            changes={changes}
            viewed={viewed}
            restoreFocus={restoreFocus}
          />
        </>
      )}
    </ReviewProgress>
  );
}
function TreeRows({
  restoreFocus,
  viewed,
  editing,
  changes,
  files,
  current,
  dir,
  folder,
  view,
}: Props & { viewed?: Viewed; restoreFocus?: (region: HTMLElement) => void }) {
  const count = editing ? files.length : changes.length;
  const entries = editing ? files : changes;
  const selectedIndex = useMemo(() => {
    if (!current) return -1;
    if (editing && !current.startsWith(dir)) return -1;
    const name = editing ? current.slice(dir.length) : current;
    return entries.findIndex(
      (entry) => (typeof entry === "string" ? entry : entry.path) === name,
    );
  }, [entries, editing, current, dir]);
  const {
    container,
    visibleRows,
    focusRow,
    setCursor,
    setOffset,
    pageStep,
    move,
    requestFolder,
  } = useTreeViewport({
    entries,
    selectedIndex,
    selectedPath: selectedIndex < 0 ? undefined : current,
    dir,
    files,
  });
  useLayoutEffect(() => {
    if (container.current) restoreFocus?.(container.current);
  }, [container, restoreFocus]);
  function enter(next: string) {
    requestFolder(next);
    folder(next);
  }
  const up = () => enter(dir.replace(/[^/]+\/$/, ""));
  const rows = visibleRows.map((index) => {
    const change = changes[index],
      name = editing ? files[index] : change.path;
    const full = editing ? dir + name : name;
    const directory = editing && name.endsWith("/");
    const state = !editing && viewed ? reviewState(viewed, change) : "unseen";
    const status =
      state === "viewed"
        ? tr("確認済み", "Viewed")
        : state === "changed"
          ? tr("確認後に変更", "Changed since review")
          : "";
    const displayName =
      !editing && change.status === "R" ? `${change.oldPath} → ${name}` : name;
    return (
      <li
        aria-posinset={index + 1}
        aria-setsize={count}
        key={full}
        style={{
          position: "absolute",
          top: index * ROW_HEIGHT_PX,
          width: "100%",
        }}
      >
        <button
          type="button"
          data-testid={editing ? "file" : "change"}
          title={full}
          data-index={index}
          aria-current={current === full ? "true" : undefined}
          aria-label={
            directory
              ? `${tr("フォルダー", "Folder")} ${full}`
              : editing
                ? full
                : `${changeType[change.status] ?? change.status} ${displayName}${status ? " · " + status : ""}`
          }
          tabIndex={index === focusRow ? 0 : -1}
          onFocus={() => setCursor(index)}
          className={full === current ? "selected" : ""}
          style={{ height: ROW_HEIGHT_PX }}
          onKeyDown={(event) => {
            if (
              isCompositionKey(event.nativeEvent) ||
              event.shiftKey ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey
            )
              return;

            switch (event.key) {
              case "ArrowDown":
                move(index + 1);
                break;
              case "ArrowUp":
                if (index === 0 && editing && dir)
                  container.current
                    ?.querySelector<HTMLButtonElement>(".parent")
                    ?.focus();
                else move(index - 1);
                break;
              case "Home":
                move(0);
                break;
              case "End":
                move(count - 1);
                break;
              case "PageUp":
                move(index - pageStep);
                break;
              case "PageDown":
                move(index + pageStep);
                break;
              case "ArrowLeft":
              case "Backspace":
                if (editing && dir) up();
                else return;
                break;
              case "ArrowRight":
                if (directory) enter(full);
                else return;
                break;
              default:
                return;
            }
            event.preventDefault();
          }}
          onClick={() => (directory ? enter(full) : view(editing, full))}
        >
          {editing ? (
            directory ? (
              <Folder />
            ) : (
              <FileCode2 />
            )
          ) : (
            <b className={change.status}>{change.status}</b>
          )}
          <span className="ellipsis">{displayName}</span>
          {state === "viewed" && <Check aria-hidden="true" />}
          {state === "changed" && (
            <small className="shrink-0 text-amber-300">{status}</small>
          )}
        </button>
      </li>
    );
  });
  return (
    <section
      className="tree flex-1 p-[7px]"
      aria-label={
        editing
          ? tr("ファイル一覧", "Files")
          : tr("変更ファイル", "Changed files")
      }
      ref={container}
      tabIndex={editing ? undefined : -1}
      onScroll={(event) => setOffset(event.currentTarget.scrollTop)}
    >
      {editing && dir && (
        <button
          type="button"
          className="parent"
          title={dir}
          aria-label={tr("親フォルダーに戻る", "Go up one folder")}
          onClick={up}
          onKeyDown={(event) => {
            if (
              event.key === "ArrowDown" &&
              !isCompositionKey(event.nativeEvent) &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey &&
              !event.shiftKey
            ) {
              event.preventDefault();
              move(0);
            }
          }}
        >
          <span className="ellipsis">‹ {dir}</span>
        </button>
      )}
      <ul
        className="m-0 list-none p-0"
        style={{ position: "relative", height: count * ROW_HEIGHT_PX }}
      >
        {rows}
      </ul>
    </section>
  );
}
