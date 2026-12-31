import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { editorAction } from "./editorStyles.ts";
import { useDismissFileActions } from "./FileActionBar.tsx";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { MarkdownUsagePanel } from "./MarkdownUsagePanel.tsx";
import type {
  MarkdownUsageMatch,
  MarkdownUsageResult,
} from "./markdownUsageSearch.ts";
import { searchMarkdownUsages } from "./searchMarkdownUsages.ts";
import { textVersion } from "./textVersion.ts";

const title = tr("見出しへのリンクを検索", "Find links to heading");
type View = MarkdownUsageResult | { kind: "loading" | "failed" };

export function useMarkdownUsages(
  session: string,
  path: string,
  savedSource: string,
  enabled: boolean,
  dirty: boolean,
  files: readonly string[] | undefined,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const active = enabled && /\.(md|markdown)$/i.test(path);
  const [result, setResult] = useState<View>();
  const [error, setError] = useState<string>();
  const pending = useRef<AbortController>(undefined);
  const opening = useRef<AbortController>(undefined);
  const clear = useCallback(() => {
    pending.current?.abort();
    pending.current = undefined;
    setResult(undefined);
    setError(undefined);
  }, []);
  const close = useCallback(() => {
    clear();
    pane.current?.focus();
  }, [clear, pane]);
  const search = useCallback(async () => {
    const editor = pane.current;
    const model = editor?.getModel();
    const position = editor?.getPosition();
    if (
      !active ||
      !editor ||
      !model ||
      !position ||
      editor.inComposition ||
      editor.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    clear();
    const request = new AbortController();
    pending.current = request;
    const changed = model.onDidChangeContent(clear);
    const switched = editor.onDidChangeModel(clear);
    request.signal.addEventListener(
      "abort",
      () => {
        changed.dispose();
        switched.dispose();
      },
      { once: true },
    );
    setResult({ kind: "loading" });
    try {
      const source = model.getValue();
      const localOnly =
        dirty ||
        model.getValue(undefined, true).replace(/\r\n?/g, "\n") !==
          savedSource.replace(/\r\n?/g, "\n");
      const view = await searchMarkdownUsages(
        {
          path,
          source,
          line: position.lineNumber,
          localOnly,
          files: localOnly ? [] : (files ?? []),
        },
        (file, maxBytes) => call("read", session, file, maxBytes),
        request.signal,
      );
      if (!request.signal.aborted) {
        if (!localOnly && !files && view.kind === "matches")
          setError(
            tr(
              "ファイル一覧を取得できないため、この文書だけを検索しました。",
              "File list unavailable. Only this document was searched.",
            ),
          );
        setResult(view);
      }
    } catch {
      if (!request.signal.aborted) setResult({ kind: "failed" });
    }
  }, [active, clear, dirty, files, pane, path, savedSource, session]);
  useLayoutEffect(() => {
    const editor = pane.current;
    if (!active || !editor) return;
    const action = editor.addAction({
      id: "grove.markdown.findHeadingLinks",
      label: title,
      contextMenuGroupId: "navigation",
      run: search,
    });
    return () => {
      action.dispose();
      clear();
    };
  }, [active, pane, clear, search]);
  async function open(match: MarkdownUsageMatch) {
    const request = pending.current;
    if (!request || request.signal.aborted) return;
    opening.current?.abort();
    if (match.path === path) {
      const position = { lineNumber: match.line, column: match.column };
      pane.current?.setPosition(position);
      pane.current?.revealPositionInCenterIfOutsideViewport(position);
      close();
      return;
    }
    if (!match.version || dirty) return;
    const selection = new AbortController();
    opening.current = selection;
    const signal = AbortSignal.any([selection.signal, request.signal]);
    const failure = (message: string) => {
      if (!signal.aborted) setError(message);
    };
    setError(undefined);
    try {
      const version = await textVersion(savedSource);
      if (signal.aborted) return;
      const opened = await openLocation(
        {
          session,
          path: match.path,
          version: match.version,
          line: match.line,
          column: match.column,
          sourceFile: { path, version },
        },
        undefined,
        signal,
        failure,
      );
      if (opened && !signal.aborted) clear();
    } catch {
      failure(
        tr(
          "リンク元を開けませんでした。",
          "Could not open the referring document.",
        ),
      );
    }
  }
  if (!active) return {};
  return {
    toolbar: <UsageButton search={search} />,
    panel: result && (
      <MarkdownUsagePanel
        result={result}
        close={close}
        open={open}
        error={error}
      />
    ),
  };
}

function UsageButton({ search }: { search: () => void }) {
  const dismiss = useDismissFileActions();
  return (
    <button
      type="button"
      className={editorAction}
      onClick={() => {
        dismiss?.();
        search();
      }}
    >
      {title}
    </button>
  );
}
