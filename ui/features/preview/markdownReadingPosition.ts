function viewportTop(panel: HTMLElement) {
  return panel.getBoundingClientRect().top + panel.clientTop;
}

export function captureMarkdownReadingPosition(panel: HTMLElement) {
  if (panel.scrollTop === 0) return;
  const content = panel.querySelector(".markdown-preview-content");
  if (!content) return;
  const top = viewportTop(panel);
  const visible = readingBlock(content, top);
  if (!visible) return;
  // A diagram and its expanded source resize independently.
  const block =
    Array.from(visible.querySelectorAll("img, pre")).find((element) => {
      const area = element.getBoundingClientRect();
      return area.top <= top && area.bottom > top;
    }) ?? visible;
  const bounds = block.getBoundingClientRect();
  const offset = bounds.top - top;
  return () => {
    if (!panel.contains(block)) return;
    const updated = block.getBoundingClientRect();
    const originalOffset =
      offset < 0 ? (offset / bounds.height) * updated.height : offset;
    panel.scrollTop += updated.top - viewportTop(panel) - originalOffset;
  };
}

function readingBlock(container: Element, top: number): Element | undefined {
  for (const block of container.children) {
    const bounds = block.getBoundingClientRect();
    if (bounds.height === 0 || bounds.bottom <= top) continue;
    if (
      container.matches("li") &&
      (bounds.top > top || !block.matches("ul, ol, p, table, blockquote, pre"))
    )
      continue;
    // Rows and list items can wrap independently when the text grows.
    if (block.matches("table, thead, tbody, tfoot, ul, ol, li, blockquote"))
      return readingBlock(block, top) ?? block;
    return block;
  }
}
