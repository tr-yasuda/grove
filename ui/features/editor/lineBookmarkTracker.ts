import { editor, Range } from "monaco-editor/editor/editor.api.js";
import {
  locateLineBookmarks,
  type LineBookmarkLookup,
} from "./lineBookmarkAnchor.ts";

type Decoration = { id: string; range: Range };
type DeletedLine = { line: number; previousVersion: number };

type WrappedLines = { before: number; first: number; last: number };
const wrapping = new WeakMap<editor.ITextModel, WrappedLines>();
const wrapsByVersion = new WeakMap<
  editor.ITextModel,
  Map<number, WrappedLines>
>();

// Monaco のゼロ幅マーカーは空行の後ろに挿入した閉じ記号まで移動する。
// 本文の上下に1行ずつ足す編集では、Undo と Redo でも元の本文行を追う。
export function withLineWrapping(
  model: editor.ITextModel,
  first: number,
  last: number,
  apply: () => boolean,
) {
  wrapping.set(model, { before: model.getAlternativeVersionId(), first, last });
  try {
    return apply();
  } finally {
    wrapping.delete(model);
  }
}

function lineWrapChange(
  model: editor.ITextModel,
  event: editor.IModelContentChangedEvent,
  previousVersion: number,
  version: number,
) {
  if (event.isFlush) wrapsByVersion.delete(model);
  const recorded = wrapsByVersion.get(model);
  if (
    recorded &&
    !event.isUndoing &&
    !event.isRedoing &&
    event.versionId > previousVersion + 1
  ) {
    for (const id of recorded.keys())
      if (id > previousVersion && id !== version) recorded.delete(id);
  }
  const pending = wrapping.get(model);
  if (pending?.before === previousVersion) {
    const history =
      wrapsByVersion.get(model) ?? new Map<number, WrappedLines>();
    history.set(version, pending);
    wrapsByVersion.set(model, history);
  }
  const wrap = wrapsByVersion
    .get(model)
    ?.get(event.isUndoing ? previousVersion : version);
  if (!wrap || wrap.before !== (event.isUndoing ? version : previousVersion))
    return;
  return event.isUndoing
    ? { first: wrap.first + 1, last: wrap.last + 1, shift: -1 }
    : { first: wrap.first, last: wrap.last, shift: 1 };
}

function trackRanges(model: editor.ITextModel, visible: boolean) {
  const decorations = new Map<string, Decoration>();
  const deleted = new Map<string, DeletedLine | null>();
  const keptAtEnd = new Map<string, DeletedLine>();
  let previousVersion = model.getAlternativeVersionId();
  let previousLength = model.getValueLength();
  const changes = model.onDidChangeContent((event) => {
    const version = model.getAlternativeVersionId();
    const wrap = lineWrapChange(model, event, previousVersion, version);
    for (const [id, decoration] of decorations) {
      const line = decoration.range.startLineNumber;
      if (wrap && line >= wrap.first && line <= wrap.last) {
        setDecoration(id, line + wrap.shift, [decoration.id]);
        continue;
      }
      const removed =
        event.isFlush ||
        event.changes.some(({ range, rangeOffset, rangeLength, text }) => {
          if (
            range.startLineNumber === range.endLineNumber ||
            !Range.containsRange(range, decoration.range)
          )
            return false;
          const removesSuffix =
            !text && rangeOffset + rangeLength === previousLength;
          if (removesSuffix && decoration.range.isEmpty()) {
            if (decoration.range.startLineNumber > range.startLineNumber)
              return true;
            // Monaco undoes a tail deletion by inserting at the preceding
            // line's end. A zero-width decoration would follow that insertion.
            keptAtEnd.set(id, { line: range.startLineNumber, previousVersion });
            return false;
          }
          return (
            range.endLineNumber > decoration.range.endLineNumber ||
            range.endColumn > 1 ||
            (decoration.range.isEmpty() && range.startColumn > 1)
          );
        });
      const range = model.getDecorationRange(decoration.id);
      if (removed || !range) {
        remove([id]);
        deleted.set(id, {
          line: decoration.range.startLineNumber,
          previousVersion,
        });
      } else decoration.range = range;
    }
    if (event.isUndoing) {
      for (const [id, kept] of keptAtEnd) {
        if (kept.previousVersion !== version) continue;
        remove([id]);
        attach(id, kept.line);
      }
      for (const [id, lost] of deleted)
        if (lost?.previousVersion === version) attach(id, lost.line);
    }
    previousVersion = version;
    previousLength = model.getValueLength();
  });

  function attach(id: string, line: number) {
    if (decorations.has(id)) return;
    deleted.delete(id);
    setDecoration(id, line, []);
  }

  function setDecoration(id: string, line: number, oldDecorations: string[]) {
    const range = new Range(line, 1, line, model.getLineMaxColumn(line));
    const [decoration] = model.deltaDecorations(oldDecorations, [
      {
        range,
        options: {
          linesDecorationsClassName: visible ? "gc-line-bookmark" : undefined,
          stickiness: editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        },
      },
    ]);
    decorations.set(id, { id: decoration, range });
  }

  function remove(ids: Iterable<string>) {
    for (const id of ids) {
      deleted.delete(id);
      keptAtEnd.delete(id);
      const decoration = decorations.get(id);
      if (!decoration) continue;
      model.deltaDecorations([decoration.id], []);
      decorations.delete(id);
    }
  }

  function line(id: string) {
    return decorations.get(id)?.range.startLineNumber;
  }

  return {
    attach,
    line,
    hasLine(lineNumber: number) {
      return [...decorations.keys()].some((id) => line(id) === lineNumber);
    },
    restore(saved: unknown, isAvailable: (id: string) => boolean) {
      if (!Array.isArray(saved)) return;
      for (const position of saved) {
        if (!Array.isArray(position)) continue;
        const [id, line]: unknown[] = position;
        if (typeof id !== "string" || !isAvailable(id)) continue;
        if (line === null) {
          remove([id]);
          deleted.set(id, null);
        } else if (
          typeof line === "number" &&
          Number.isSafeInteger(line) &&
          line > 0 &&
          line <= model.getLineCount()
        ) {
          attach(id, line);
        }
      }
    },
    snapshot() {
      const lines = new Map<string, number | null>();
      for (const [id, decoration] of decorations)
        lines.set(id, decoration.range.startLineNumber);
      for (const id of deleted.keys()) lines.set(id, null);
      return lines;
    },
    retain(ids: ReadonlySet<string>) {
      remove(
        [...decorations.keys(), ...deleted.keys()].filter((id) => !ids.has(id)),
      );
    },
    remove,
    dispose() {
      changes.dispose();
      remove([...decorations.keys(), ...deleted.keys()]);
    },
  };
}

export function trackLineBookmarks(model: editor.ITextModel) {
  const bookmarks = trackRanges(model, true);
  let restoredDraft: ReturnType<typeof trackRanges> | undefined;
  let restoredCandidates:
    | { text: string; ranges: ReturnType<typeof trackRanges> }
    | undefined;
  let pending:
    | {
        cancel: () => void;
        capture: () => Promise<Map<string, number | null>>;
        candidates: { text: string; ranges: ReturnType<typeof trackRanges> };
      }
    | undefined;

  function snapshot() {
    return new Map([
      ...(restoredDraft?.snapshot() ?? []),
      ...bookmarks.snapshot(),
    ]);
  }

  function locate(
    requested: ReadonlyMap<string, LineBookmarkLookup>,
    isAvailable: (id: string) => boolean,
  ) {
    pending?.cancel();
    const controller = new AbortController();
    const inherited = restoredCandidates;
    restoredCandidates = undefined;
    const text = inherited?.text ?? model.getValue(undefined, true);
    const candidates = inherited?.ranges ?? trackRanges(model, false);
    const lineCount = model.getLineCount();
    const candidateKey = (id: string, line: number) =>
      JSON.stringify([id, line]);
    if (!inherited)
      for (const [
        id,
        { anchor, prepared, observed, priorPreparations },
      ] of requested) {
        for (const candidate of [
          anchor,
          prepared?.anchor,
          observed?.anchor,
          ...(priorPreparations ?? []).map((entry) => entry.anchor),
        ]) {
          if (candidate && candidate.line <= lineCount)
            candidates.attach(candidateKey(id, candidate.line), candidate.line);
        }
      }

    const verified = locateLineBookmarks(
      text,
      requested,
      controller.signal,
    ).catch(() => new Map<string, number>());
    function project(
      lines: ReadonlyMap<string, number>,
      positions: ReadonlyMap<string, number | null>,
    ) {
      const resolved = new Map<string, number | null>();
      for (const [id, line] of lines) {
        const position = positions.get(candidateKey(id, line));
        if (position !== undefined) resolved.set(id, position);
      }
      return resolved;
    }
    const capture = () => {
      // A save takes positions from its own snapshot while verification is pending.
      const positions = candidates.snapshot();
      return verified.then((lines) => project(lines, positions));
    };
    const lookup = {
      capture,
      candidates: { text, ranges: candidates },
      cancel: () => {
        controller.abort();
        candidates.dispose();
      },
    };
    pending = lookup;
    void verified
      .then((lines) => {
        if (controller.signal.aborted) return;
        const matches = project(lines, candidates.snapshot());
        for (const id of bookmarks.snapshot().keys()) matches.delete(id);
        bookmarks.restore([...matches], isAvailable);
      })
      .finally(() => {
        if (pending === lookup) pending = undefined;
        if (!controller.signal.aborted) candidates.dispose();
      });
  }

  return {
    ...bookmarks,
    snapshot,
    snapshotForSave() {
      const positions = snapshot();
      const matches = pending?.capture();
      return (
        matches?.then((matched) => new Map([...matched, ...positions])) ??
        Promise.resolve(positions)
      );
    },
    snapshotDraftCandidates(base: string) {
      const source = pending?.candidates ?? restoredCandidates;
      return source?.text === base ? [...source.ranges.snapshot()] : undefined;
    },
    restoreDraft(saved: unknown, base?: string, unverified?: unknown) {
      pending?.cancel();
      pending = undefined;
      restoredDraft?.dispose();
      restoredDraft = trackRanges(model, false);
      restoredDraft.restore(saved, () => true);
      restoredCandidates?.ranges.dispose();
      restoredCandidates = undefined;
      if (base !== undefined && Array.isArray(unverified)) {
        const ranges = trackRanges(model, false);
        ranges.restore(unverified, () => true);
        restoredCandidates = { text: base, ranges };
      }
    },
    retain(ids: ReadonlySet<string>) {
      if (restoredDraft) {
        bookmarks.restore([...restoredDraft.snapshot()], (id) => ids.has(id));
        restoredDraft.dispose();
        restoredDraft = undefined;
      }
      bookmarks.retain(ids);
      if (!ids.size) {
        restoredCandidates?.ranges.dispose();
        restoredCandidates = undefined;
      }
    },
    locate,
    resolving: () => !!pending,
    dispose() {
      pending?.cancel();
      restoredDraft?.dispose();
      restoredCandidates?.ranges.dispose();
      bookmarks.dispose();
    },
  };
}
