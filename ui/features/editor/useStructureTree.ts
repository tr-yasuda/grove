import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  getJavaScriptWorker,
  getTypeScriptWorker,
} from "monaco-editor/languages/features/typescript/register.js";
import { type RefObject, useEffect, useState } from "react";
import type { DocumentSymbol } from "../../../src/modules/lsp/contracts.ts";
import {
  currentStructurePath,
  parseStructureTree,
  structureFromDocumentSymbols,
  type StructureSymbol,
} from "./structureTree.ts";

const REFRESH_DEBOUNCE_MS = 150;
const WORKER_DEADLINE_MS = 5_000;
const noPath: readonly StructureSymbol[] = [];

export type DocumentSymbolReader = (
  model: editor.ITextModel,
  signal: AbortSignal,
) => Promise<DocumentSymbol[]>;

type StructureSnapshot = {
  status: "ready";
  model: editor.ITextModel;
  version: number;
  symbols: readonly StructureSymbol[];
  readDocumentSymbols?: DocumentSymbolReader;
};
export class StructureReadError extends Error {}
type StructureState =
  | { status: "loading" }
  | { status: "failed"; message?: string }
  | StructureSnapshot;

export function useStructureTree(
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  retry: number,
  readDocumentSymbols?: DocumentSymbolReader,
) {
  const [state, setState] = useState<StructureState>({ status: "loading" });
  const [cursorPath, setCursorPath] = useState(noPath);

  useEffect(() => {
    const currentEditor = editorRef.current;
    if (!currentEditor) return;
    const pane = currentEditor;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let request = 0;
    let snapshot: StructureSnapshot | undefined;

    function followCursor() {
      const position = pane.getPosition();
      if (
        !snapshot ||
        !position ||
        pane.getModel() !== snapshot.model ||
        snapshot.model.getVersionId() !== snapshot.version
      )
        return;
      const path = currentStructurePath(
        snapshot.symbols,
        snapshot.model.getOffsetAt(position),
      );
      setCursorPath((previous) =>
        previous.at(-1) === path.at(-1) ? previous : path,
      );
    }

    function invalidate() {
      ++request;
      clearTimeout(scheduled);
      clearTimeout(deadline);
      controller?.abort();
      snapshot = undefined;
    }

    async function load() {
      const model = pane.getModel();
      if (!model) {
        setState({ status: "failed" });
        return;
      }
      const version = model.getVersionId();
      const sequence = ++request;
      const isCurrent = () =>
        sequence === request &&
        editorRef.current === pane &&
        pane.getModel() === model &&
        model.getVersionId() === version;

      const timeout = readDocumentSymbols
        ? undefined
        : setTimeout(() => {
            if (!isCurrent()) return;
            ++request;
            setState({ status: "failed" });
          }, WORKER_DEADLINE_MS);
      deadline = timeout;

      try {
        let symbols: readonly StructureSymbol[];
        if (readDocumentSymbols) {
          controller = new AbortController();
          const declarations = await readDocumentSymbols(
            model,
            controller.signal,
          );
          if (!isCurrent()) return;
          symbols = structureFromDocumentSymbols(
            declarations,
            ({ line, character }) =>
              model.getOffsetAt({
                lineNumber: line + 1,
                column: character + 1,
              }),
          );
        } else {
          const worker =
            model.getLanguageId() === "typescript"
              ? await getTypeScriptWorker()
              : await getJavaScriptWorker();
          if (!isCurrent()) return;
          const client = await worker(model.uri);
          if (!isCurrent()) return;
          const tree: unknown = await client.getNavigationTree(
            model.uri.toString(),
          );
          if (!isCurrent()) return;
          symbols = parseStructureTree(tree, model.getValueLength());
        }
        snapshot = {
          status: "ready",
          model,
          version,
          symbols,
          readDocumentSymbols,
        };
        setState(snapshot);
        followCursor();
      } catch (error) {
        if (isCurrent())
          setState({
            status: "failed",
            message:
              error instanceof StructureReadError ? error.message : undefined,
          });
      } finally {
        clearTimeout(timeout);
      }
    }

    function refresh() {
      invalidate();
      setCursorPath(noPath);
      setState((previous) =>
        previous.status === "loading" ? previous : { status: "loading" },
      );
      scheduled = setTimeout(() => void load(), REFRESH_DEBOUNCE_MS);
    }

    const content = pane.onDidChangeModelContent(refresh);
    const model = pane.onDidChangeModel(refresh);
    const cursor = pane.onDidChangeCursorPosition(followCursor);
    setCursorPath(noPath);
    setState((previous) =>
      previous.status === "loading" ? previous : { status: "loading" },
    );
    void load();
    return () => {
      invalidate();
      content.dispose();
      model.dispose();
      cursor.dispose();
    };
  }, [editorRef, retry, readDocumentSymbols]);

  if (
    state.status === "ready" &&
    state.readDocumentSymbols !== readDocumentSymbols
  )
    return { state: { status: "loading" } as const, cursorPath: noPath };
  return { state, cursorPath };
}
