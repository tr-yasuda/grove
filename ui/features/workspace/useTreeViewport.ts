import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

// Fixed rows make Home/End and PageUp/PageDown independent of repository size.
export const ROW_HEIGHT_PX = 30;
const OVERSCAN_ROWS = 10;
const INITIAL_HEIGHT_PX = 600;

type TreeEntry = string | { path: string };
function entryPath(entry: TreeEntry | undefined) {
  return typeof entry === "string" ? entry : entry?.path;
}

type TreeLocation = {
  entries: TreeEntry[];
  selectedIndex: number;
  selectedPath: string | undefined;
  dir: string;
  files: string[];
};

export function useTreeViewport({
  entries,
  selectedIndex,
  selectedPath,
  dir,
  files,
}: TreeLocation) {
  const container = useRef<HTMLElement>(null);
  const [offset, setOffset] = useState(0);
  const [height, setHeight] = useState(INITIAL_HEIGHT_PX);
  const count = entries.length;
  const [cursor, updateCursor] = useState(() => ({
    index: Math.max(0, selectedIndex),
    path: entryPath(entries[Math.max(0, selectedIndex)]),
  }));
  const setCursor = useCallback(
    (index: number) => {
      const path = entryPath(entries[index]);
      updateCursor((previous) =>
        previous.index === index && previous.path === path
          ? previous
          : { index, path },
      );
    },
    [entries],
  );
  const previousDir = useRef(dir);
  const previousSelection = useRef<string | undefined>(undefined);
  const folderRequest = useRef<string | undefined>(undefined);
  const pendingFocus = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const viewport = container.current;
    if (!viewport) return;
    const observer = new ResizeObserver(() => setHeight(viewport.clientHeight));
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);
  const reveal = useCallback(
    (index: number, focus: boolean) => {
      const viewport = container.current;
      if (!viewport) return;
      if (!count) {
        viewport.scrollTop = 0;
        setOffset(0);
        if (focus)
          viewport.querySelector<HTMLButtonElement>(".parent")?.focus();
        return;
      }
      const target = Math.max(0, Math.min(index, count - 1));
      setCursor(target);
      const button = viewport.querySelector<HTMLButtonElement>(
        `[data-index="${target}"]`,
      );
      if (button) {
        if (focus) button.focus({ preventScroll: true });
        if (focus || target !== 0 || viewport.scrollTop)
          button.scrollIntoView({ block: "nearest" });
        return;
      }
      viewport.scrollTop = target * ROW_HEIGHT_PX;
      setOffset(viewport.scrollTop);
      if (focus) pendingFocus.current = target;
    },
    [count, setCursor],
  );
  useLayoutEffect(() => {
    const previous = previousDir.current;
    previousDir.current = dir;
    const selectionChanged = previousSelection.current !== selectedPath;
    previousSelection.current = selectedPath;
    // Background repository updates must not return a browsing cursor to
    // the file in the editor every time the list grows or shrinks.
    if (dir === previous && !selectionChanged) return;
    if (dir !== previous && folderRequest.current === dir) {
      // Returning to a parent should restore the folder we just left, even
      // when that row is thousands of entries below the top of the parent.
      folderRequest.current = undefined;
      const child = previous.startsWith(dir)
        ? files.indexOf(previous.slice(dir.length))
        : -1;
      reveal(Math.max(0, child), true);
    } else if (selectedIndex >= 0) reveal(selectedIndex, false);
    else if (dir !== previous) reveal(0, false);
  }, [dir, selectedPath, selectedIndex, files, reveal]);
  // No global query or delayed callback can focus another session after a switch.
  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index === undefined) return;
    const target = container.current?.querySelector<HTMLButtonElement>(
      `[data-index="${index}"]`,
    );
    if (target) {
      pendingFocus.current = undefined;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
  });
  const start = Math.max(
    0,
    Math.min(count, Math.floor(offset / ROW_HEIGHT_PX)) - OVERSCAN_ROWS,
  );
  const end = Math.min(
    count,
    start + Math.ceil(height / ROW_HEIGHT_PX) + 2 * OVERSCAN_ROWS,
  );
  const visibleRows = Array.from(
    { length: end - start },
    (_, row) => start + row,
  );
  // Preserve the focused button while the user scrolls with a wheel. Removing
  // it moves focus to the document body and breaks subsequent navigation.
  // Keep key repeats O(1). Only scan when a refresh moved the pinned path.
  const focusRow = useMemo(() => {
    if (cursor.path && entryPath(entries[cursor.index]) !== cursor.path) {
      const relocated = entries.findIndex(
        (entry) => entryPath(entry) === cursor.path,
      );
      if (relocated >= 0) return relocated;
    }
    return Math.min(cursor.index, count - 1);
  }, [cursor, entries, count]);
  if (focusRow >= 0 && focusRow < start) visibleRows.unshift(focusRow);
  if (focusRow >= end) visibleRows.push(focusRow);
  return {
    container,
    visibleRows,
    focusRow,
    setCursor,
    setOffset,
    pageStep: Math.max(1, Math.floor(height / ROW_HEIGHT_PX) - 1),
    move: (index: number) => reveal(index, true),
    requestFolder: (next: string) => {
      folderRequest.current = next;
    },
  };
}
