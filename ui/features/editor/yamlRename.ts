import {
  readYamlAnchors,
  type YamlAnchorIndex,
  type YamlOccurrence,
} from "./yamlAnchors.ts";
import type {
  YamlRenameRequest,
  YamlRenameResult,
} from "./yamlRenameRequest.ts";

const MAX_YAML_CODE_UNITS = 512 * 1024;

type ReadyIndex = Extract<YamlAnchorIndex, { kind: "ready" }>;

function orderedSymbols(index: ReadyIndex) {
  const symbols: { occurrence: YamlOccurrence; anchorIndex: number | null }[] =
    [];
  for (const [anchorIndex, anchor] of index.anchors.entries()) {
    symbols.push({ occurrence: anchor, anchorIndex });
    for (const reference of anchor.references)
      symbols.push({ occurrence: reference, anchorIndex });
  }
  for (const reference of index.unresolved)
    symbols.push({ occurrence: reference, anchorIndex: null });
  return symbols.sort(
    (left, right) => left.occurrence.start - right.occurrence.start,
  );
}

export function planYamlRename({
  text,
  start,
  end,
  name,
  maxEdits,
}: YamlRenameRequest): YamlRenameResult {
  if (text.length > MAX_YAML_CODE_UNITS) return { kind: "limit" };
  // yaml 2.9.1 は 1.1 の改行をアンカー名に含め、名前の置換で改行やコメントまで消してしまう。
  if (/[\u0085\u2028\u2029]/u.test(text)) return { kind: "lineBreak" };
  const index = readYamlAnchors(text);
  if (index.kind === "limit") return index;
  if (index.invalidDocuments.length > 0) return { kind: "syntax" };

  function selected(occurrence: YamlOccurrence) {
    return start === end
      ? occurrence.start <= start && start <= occurrence.end
      : end === occurrence.end &&
          (start === occurrence.start || start === occurrence.start + 1);
  }

  const targetIndex = index.anchors.findIndex(
    (anchor) => selected(anchor) || anchor.references.some(selected),
  );
  const target = index.anchors[targetIndex];
  if (!target) return { kind: "outside" };
  const count = target.references.length + 1;
  if (count > maxEdits) return { kind: "limit" };
  if (name === undefined)
    return {
      kind: "target",
      name: target.name,
      document: target.document,
      definition: target.start,
      count,
    };

  if (
    text.length + count * (name.length - target.name.length) >
    MAX_YAML_CODE_UNITS
  )
    return { kind: "limit" };

  // YAML 1.2.2 §6.9.2 の名前に使える文字のうち、1.1 §5.4 で改行になる NEL・LS・PS も除く。
  // yaml 2.9.1 はこれらを 1.1 の文書でも名前の一部として受理する。
  if (
    name.length === 0 ||
    /[^!-~\u00a0-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u.test(name) ||
    /[[\]{},\u2028\u2029\ufeff]/u.test(name)
  )
    return { kind: "invalid" };
  if (name === target.name) return { kind: "unchanged" };

  const edits = [target, ...target.references].map((occurrence) => ({
    start: occurrence.start + 1,
    end: occurrence.end,
  }));
  const parts: string[] = [];
  let previousEnd = 0;
  for (const edit of edits) {
    parts.push(text.slice(previousEnd, edit.start), name);
    previousEnd = edit.end;
  }
  parts.push(text.slice(previousEnd));
  const after = parts.join("");
  const nextIndex = readYamlAnchors(after);
  if (nextIndex.kind === "limit") return nextIndex;
  if (nextIndex.invalidDocuments.length > 0) return { kind: "syntax" };
  const beforeSymbols = orderedSymbols(index);
  const afterSymbols = orderedSymbols(nextIndex);
  if (beforeSymbols.length !== afterSymbols.length) return { kind: "conflict" };

  let offsetChange = 0;
  for (const [
    position,
    { occurrence, anchorIndex },
  ] of beforeSymbols.entries()) {
    const next = afterSymbols[position];
    const expectedName = anchorIndex === targetIndex ? name : occurrence.name;
    const expectedStart = occurrence.start + offsetChange;
    offsetChange += expectedName.length - occurrence.name.length;
    if (
      !next ||
      next.anchorIndex !== anchorIndex ||
      next.occurrence.document !== occurrence.document ||
      next.occurrence.name !== expectedName ||
      next.occurrence.start !== expectedStart ||
      next.occurrence.end !== occurrence.end + offsetChange
    )
      return { kind: "conflict" };
  }
  return { kind: "plan", edits, after };
}
