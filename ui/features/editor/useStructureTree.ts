import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  getJavaScriptWorker,
  getTypeScriptWorker,
} from "monaco-editor/languages/features/typescript/register.js";
import { type RefObject, useEffect, useState } from "react";
import {
  currentStructurePath,
  parseStructureTree,
  type StructureSymbol,
} from "./structureTree.ts";

const REFRESH_DEBOUNCE_MS = 150;
const WORKER_DEADLINE_MS = 5_000;
const noPath: readonly StructureSymbol[] = [];

type StructureSnapshot = {
  status: "ready";
  model: editor.ITextModel;
  version: number;
  symbols: readonly StructureSymbol[];
};
type StructureState = { status: "loading" | "failed" } | StructureSnapshot;

export function useStructureTree(
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  retry: number,
) {
  const [state, setState] = useState<StructureState>({ status: "loading" });
  const [cursorPath, setCursorPath] = useState(noPath);

  useEffect(() => {
    const currentEditor = editorRef.current;
    if (!currentEditor) return;
    const pane = currentEditor;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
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

      const timeout = setTimeout(() => {
        if (!isCurrent()) return;
        ++request;
        setState({ status: "failed" });
      }, WORKER_DEADLINE_MS);
      deadline = timeout;

      try {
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
        snapshot = {
          status: "ready",
          model,
          version,
          symbols: parseStructureTree(tree, model.getValueLength()),
        };
        setState(snapshot);
        followCursor();
      } catch {
        if (isCurrent()) setState({ status: "failed" });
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
  }, [editorRef, retry]);

  return { state, cursorPath };
}
