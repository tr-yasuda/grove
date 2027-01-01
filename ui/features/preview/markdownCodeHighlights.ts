export type CodeColor = "comment" | "keyword" | "string" | "number" | "type";

export type CodeSpan = {
  from: number;
  to: number;
  color: CodeColor;
};

export function highlightMarkdownCode(
  text: Text,
  spans: readonly CodeSpan[],
): () => void {
  const registry = globalThis.CSS?.highlights;
  if (
    !registry ||
    typeof Highlight !== "function" ||
    typeof StaticRange !== "function"
  ) {
    return () => {};
  }
  const registrations: {
    name: string;
    highlight: Highlight;
    range: StaticRange;
  }[] = [];
  for (const { from, to, color } of spans) {
    const name = `grove-code-${color}`;
    let highlight = registry.get(name);
    if (!highlight) {
      highlight = new Highlight();
      registry.set(name, highlight);
    }
    const range = new StaticRange({
      startContainer: text,
      startOffset: from,
      endContainer: text,
      endOffset: to,
    });
    highlight.add(range);
    registrations.push({ name, highlight, range });
  }
  return () => {
    for (const { name, highlight, range } of registrations) {
      highlight.delete(range);
      if (highlight.size === 0 && registry.get(name) === highlight) {
        registry.delete(name);
      }
    }
    registrations.length = 0;
  };
}
