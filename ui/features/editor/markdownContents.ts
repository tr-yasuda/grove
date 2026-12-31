import { markdownHeadings } from "../preview/markdownHeadings.ts";

const marker = "<!-- TOC -->";
const omission = "<!-- omit from toc -->";

export function contentsPlan(text: string, line: number) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  const { headings, markers, boundaries } = markdownHeadings(text);
  // A leading YAML or TOML block must stay at byte zero for static site generators.
  const opening = lines[0].trimEnd();
  const metadataEnd =
    opening === "---" || opening === "+++"
      ? lines.findIndex(
          (value, i) =>
            i > 0 &&
            (value.trimEnd() === opening ||
              (opening === "---" && value.trimEnd() === "...")),
        ) + 1
      : 0;
  const [start = line, end = line] = markers;
  const update = markers.length > 0;
  if (start <= metadataEnd) throw Error("position");
  if (update) {
    const entries = lines.slice(start, end - 1);
    if (
      markers.length !== 2 ||
      entries.some(
        (entry) =>
          entry.trim() &&
          !/^(?:  )*- \[(?:\\.|[^[\]\\])+\]\(#[\p{L}\p{M}\p{N}_-]+\)$/u.test(
            entry,
          ),
      )
    )
      throw Error("markers");
  } else if (!boundaries.includes(line)) throw Error("position");
  const safeLines = new Set(boundaries);
  const choices = headings
    .filter((heading) => heading.line > metadataEnd)
    .map((heading) => ({
      ...heading,
      canToggle:
        !!heading.label &&
        !!heading.slug &&
        (heading.omitted || safeLines.has(heading.line)),
    }));
  return { text, lines, eol, headings: choices, start, end, update, safeLines };
}

type Plan = ReturnType<typeof contentsPlan>;

function links(plan: Plan, excluded: ReadonlySet<number>) {
  const ancestors: number[] = [];
  const entries: string[] = [];
  for (const { line, label, depth, slug } of plan.headings) {
    if (!slug || !label || excluded.has(line)) continue;
    while (ancestors.length && ancestors[ancestors.length - 1] >= depth)
      ancestors.pop();
    const escaped = label.replace(/[\\[\]<>*_`~&]/g, "\\$&");
    entries.push(
      "  ".repeat(ancestors.length) + "- [" + escaped + "](#" + slug + ")",
    );
    ancestors.push(depth);
  }
  return entries;
}

export function contentsEdit(plan: Plan, excluded: ReadonlySet<number>) {
  const { text, lines, eol, start, end, update } = plan;
  const entries = links(plan, excluded);
  if (!entries.length) throw Error("empty");
  const block = [marker, "", ...entries, "", marker].join(eol);
  const changes: { from: number; to: number; text: string }[] = [];
  const offsets = [0];
  for (const line of lines)
    offsets.push(offsets[offsets.length - 1] + line.length + eol.length);
  const from = offsets[start - 1];
  if (update)
    changes.push({ from, to: offsets[end] - eol.length, text: block });
  else {
    const before = start > 1 && lines[start - 2].trim() ? eol : "";
    const after = lines[start - 1].trim() ? eol + eol : eol;
    changes.push({ from, to: from, text: before + block + after });
  }
  for (const { line, omitted, label, slug } of plan.headings) {
    if (!label || !slug || omitted === excluded.has(line)) continue;
    const position = offsets[line - 1];
    if (omitted) {
      let first = line - 1;
      while (
        first > 1 &&
        plan.safeLines.has(first - 1) &&
        lines[first - 2].trim() === omission
      )
        first--;
      changes.push({ from: offsets[first - 1], to: position, text: "" });
    } else changes.push({ from: position, to: position, text: omission + eol });
  }
  changes.sort((a, b) => a.from - b.from);
  let previous = 0;
  const parts: string[] = [];
  for (const change of changes) {
    parts.push(text.slice(previous, change.from), change.text);
    previous = change.to;
  }
  parts.push(text.slice(previous));
  return { text: parts.join(""), changes, block };
}

export function preservesHeadings(
  plan: Plan,
  text: string,
  excluded: ReadonlySet<number>,
) {
  try {
    const next = contentsPlan(text, 1);
    return (
      next.update &&
      next.headings.length === plan.headings.length &&
      next.headings.every((heading, index) => {
        const prior = plan.headings[index];
        return (
          heading.depth === prior.depth &&
          heading.slug === prior.slug &&
          heading.label === prior.label &&
          heading.omitted === excluded.has(prior.line)
        );
      })
    );
  } catch {
    return false;
  }
}
