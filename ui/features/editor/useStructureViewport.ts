import { useCallback, useLayoutEffect, useRef, useState } from "react";

export const STRUCTURE_ROW_HEIGHT_PX = 26;
const OVERSCAN_ROWS = 8;
const INITIAL_VIEWPORT_HEIGHT_PX = 420;

export function useStructureViewport(
  count: number,
  focused: number,
  current: number | undefined,
) {
  const tree = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(INITIAL_VIEWPORT_HEIGHT_PX);
  const [scrollTop, setScrollTop] = useState(0);

  useLayoutEffect(() => {
    const viewport = tree.current;
    if (!viewport) return;
    const observer = new ResizeObserver(() => setHeight(viewport.clientHeight));
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  const reveal = useCallback((index: number) => {
    const viewport = tree.current;
    if (!viewport) return;
    const rowTop = index * STRUCTURE_ROW_HEIGHT_PX;
    const rowBottom = rowTop + STRUCTURE_ROW_HEIGHT_PX;
    const viewportTop = viewport.scrollTop;
    const viewportBottom = viewportTop + viewport.clientHeight;
    if (rowTop < viewportTop) viewport.scrollTop = rowTop;
    if (rowBottom > viewportBottom)
      viewport.scrollTop = rowBottom - viewport.clientHeight;
    setScrollTop(viewport.scrollTop);
  }, []);

  useLayoutEffect(() => {
    if (count)
      reveal(
        document.activeElement === tree.current ? focused : (current ?? 0),
      );
  }, [count, current, focused, reveal]);

  const first = Math.max(
    0,
    Math.min(count - 1, Math.floor(scrollTop / STRUCTURE_ROW_HEIGHT_PX)) -
      OVERSCAN_ROWS,
  );
  const end = Math.min(
    count,
    first + Math.ceil(height / STRUCTURE_ROW_HEIGHT_PX) + 2 * OVERSCAN_ROWS,
  );
  const indices = Array.from(
    { length: end - first },
    (_value, index) => first + index,
  );
  // aria-activedescendant must keep pointing to an existing row during scrolling.
  if (count && focused < first) indices.unshift(focused);
  if (count && focused >= end) indices.push(focused);

  return { tree, indices, reveal, setScrollTop };
}
