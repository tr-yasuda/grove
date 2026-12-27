import { editor, Range } from "monaco-editor/editor/editor.api.js";

type Decoration = { id: string; range: Range };
type DeletedLine = { line: number; previousVersion: number };

export function trackLineBookmarks(model: editor.ITextModel) {
  const decorations = new Map<string, Decoration>();
  const deleted = new Map<string, DeletedLine | null>();
  let previousVersion = model.getAlternativeVersionId();
  const changes = model.onDidChangeContent((event) => {
    const version = model.getAlternativeVersionId();
    for (const [id, decoration] of decorations) {
      const removed =
        event.isFlush ||
        event.changes.some(({ range }) => {
          const spansLines = range.startLineNumber !== range.endLineNumber;
          const joinsEmptyLine =
            decoration.range.isEmpty() && range.startColumn > 1;
          return (
            spansLines &&
            Range.containsRange(range, decoration.range) &&
            (range.endLineNumber > decoration.range.endLineNumber ||
              range.endColumn > 1 ||
              joinsEmptyLine)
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
      for (const [id, lost] of deleted)
        if (lost?.previousVersion === version) attach(id, lost.line);
    }
    previousVersion = version;
  });

  function attach(id: string, line: number) {
    if (decorations.has(id)) return;
    deleted.delete(id);
    const range = new Range(line, 1, line, model.getLineMaxColumn(line));
    const [decoration] = model.deltaDecorations(
      [],
      [
        {
          range,
          options: {
            linesDecorationsClassName: "gc-line-bookmark",
            stickiness:
              editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        },
      ],
    );
    decorations.set(id, { id: decoration, range });
  }

  function remove(ids: Iterable<string>) {
    for (const id of ids) {
      deleted.delete(id);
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
