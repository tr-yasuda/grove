import { ident, parse, walk } from "css-tree";

const MAX_SELECTOR_PREVIEW_CODE_UNITS = 140;

function selectorPreview(
  source: string,
  start: number,
  end: number,
  matchStart: number,
  matchEnd: number,
) {
  if (end - start <= MAX_SELECTOR_PREVIEW_CODE_UNITS)
    return source.slice(start, end);
  const matchLength = matchEnd - matchStart;
  const precedingContext = Math.max(
    0,
    MAX_SELECTOR_PREVIEW_CODE_UNITS - matchLength,
  );
  const previewStart = Math.max(
    start,
    Math.min(
      end - MAX_SELECTOR_PREVIEW_CODE_UNITS,
      matchStart - Math.floor(precedingContext / 2),
    ),
  );
  const previewEnd = Math.min(
    end,
    previewStart + MAX_SELECTOR_PREVIEW_CODE_UNITS,
  );
  const prefix = previewStart > start ? "…" : "";
  const suffix = previewEnd < end ? "…" : "";
  return prefix + source.slice(previewStart, previewEnd) + suffix;
}

export function cssClassSelectors(
  source: string,
  className: string,
  limit: number,
) {
  const matches: { offset: number; selector: string }[] = [];
  let partial = false;
  const stylesheet = parse(source, {
    positions: true,
    parseValue: false,
    onParseError: () => {
      partial = true;
    },
  });
  walk(stylesheet, {
    visit: "Rule",
    enter(rule) {
      if (rule.prelude.type !== "SelectorList") return;
      for (const selector of rule.prelude.children) {
        const selectorLocation = selector.loc;
        if (!selectorLocation) continue;
        walk(selector, {
          visit: "ClassSelector",
          enter(node) {
            if (!node.loc || ident.decode(node.name) !== className) return;
            if (matches.length >= limit) {
              partial = true;
              return walk.break;
            }
            const { start, end } = node.loc;
            matches.push({
              offset: start.offset,
              selector: selectorPreview(
                source,
                selectorLocation.start.offset,
                selectorLocation.end.offset,
                start.offset,
                end.offset,
              ),
            });
          },
        });
        if (matches.length >= limit && partial) return walk.break;
      }
    },
  });
  return { matches, partial };
}
