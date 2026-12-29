import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { Search } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { FileAction } from "./FileActionBar.tsx";
import type { EditorLocation } from "./FileEditor.tsx";
import type { findCustomMediaDeclarations } from "./customMedia.ts";
import type { CustomMediaSearch } from "./customMedia.worker.ts";
import CustomMediaWorker from "./customMedia.worker.ts?worker";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";

const MAX_STYLESHEET_CODE_UNITS = 512 * 1024;
const SEARCH_TIMEOUT_MS = 2_000;

type Snapshot = { model: editor.ITextModel; version: number };
type View =
  | { kind: "status" | "alert"; message: string }
  | {
      kind: "choices";
      snapshot: Snapshot;
      truncated: boolean;
      choices: {
        offset: number;
        nameLength: number;
        preview: string;
        lineNumber: number;
        column: number;
      }[];
    };

async function searchDeclarations(
  request: CustomMediaSearch,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const worker = new CustomMediaWorker();
  return new Promise<ReturnType<typeof findCustomMediaDeclarations>>(
    (resolve, reject) => {
      function finish() {
        signal.removeEventListener("abort", abort);
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        worker.terminate();
      }
      function abort() {
        finish();
        reject(signal.reason);
      }
      function failed() {
        finish();
        reject(new Error("Could not search custom media declarations"));
      }
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({
        data,
      }: MessageEvent<ReturnType<typeof findCustomMediaDeclarations>>) => {
        finish();
        resolve(data);
      };
      worker.onerror = failed;
      worker.onmessageerror = failed;
      try {
        worker.postMessage(request);
      } catch {
        failed();
      }
    },
  );
}

export function useCustomMediaNavigation(
  session: string,
  path: string,
  enabled: boolean,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  jump: (location: EditorLocation, definitionNameLength: number) => void,
) {
  const context = useMemo(
    () => ({ session, path, enabled }),
    [session, path, enabled],
  );
  const [state, setState] = useState<{ context: typeof context; view: View }>();
  const request = useRef<AbortController | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const shown = state?.context === context ? state.view : undefined;
  const panelOpen = !!shown;
  const title = tr(
    "カスタムメディアの宣言を探す",
    "Find custom media declarations",
  );

  useLayoutEffect(
    () => () => {
      request.current?.abort();
      request.current = undefined;
    },
    [context],
  );
  const clear = useCallback(() => {
    request.current?.abort();
    request.current = undefined;
    setState(undefined);
  }, []);
  const close = useCallback(() => {
    clear();
    pane.current?.focus();
  }, [clear, pane]);

  useLayoutEffect(() => {
    const results = panel.current;
    if (!results) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      event.preventDefault();
      close();
    }
    results.addEventListener("keydown", escape);
    results.focus();
    return () => results.removeEventListener("keydown", escape);
  }, [panelOpen, close]);

  function open(
    { model, version }: Snapshot,
    offset: number,
    nameLength: number,
  ) {
    const codeEditor = pane.current;
    clear();
    if (codeEditor?.getModel() !== model || model.getVersionId() !== version) {
      codeEditor?.focus();
      return;
    }
    const position = model.getPositionAt(offset);
    jump({ line: position.lineNumber, column: position.column }, nameLength);
  }

  async function search() {
    const codeEditor = pane.current;
    if (
      !codeEditor ||
      codeEditor.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    const model = codeEditor.getModel();
    const position = codeEditor.getPosition();
    if (!model || !position) return;
    const show = (view: View) => setState({ context, view });
    if (model.getValueLength() > MAX_STYLESHEET_CODE_UNITS) {
      show({
        kind: "alert",
        message: tr(
          "CSS の本文が検索上限を超えています。",
          "The stylesheet exceeds the search limit.",
        ),
      });
      return;
    }

    const snapshot = { model, version: model.getVersionId() };
    request.current?.abort();
    const pending = new AbortController();
    request.current = pending;
    const invalidations = [
      model.onDidChangeContent(clear),
      codeEditor.onDidChangeModel(clear),
      codeEditor.onDidChangeCursorSelection(clear),
      codeEditor.onDidCompositionStart(clear),
    ];
    pending.signal.addEventListener(
      "abort",
      () => {
        for (const listener of invalidations) listener.dispose();
      },
      { once: true },
    );
    const signal = AbortSignal.any([
      pending.signal,
      AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    ]);
    const isCurrent = () =>
      !pending.signal.aborted &&
      pane.current?.getModel() === model &&
      model.getVersionId() === snapshot.version;

    show({
      kind: "status",
      message: tr("CSS を検索しています…", "Searching CSS…"),
    });
    try {
      const result = await searchDeclarations(
        {
          source: model.getValue(),
          cursor: model.getOffsetAt(position),
        },
        signal,
      );
      if (!isCurrent()) return;
      if (!result) {
        show({
          kind: "status",
          message: tr(
            "@media のカスタムメディア名にカーソルを置いてください。",
            "Place the cursor on a custom media name in an @media query.",
          ),
        });
      } else if (result.declarations.length === 0) {
        show({
          kind: "status",
          message: tr(
            "このファイルに一致する宣言がありません。",
            "No matching declaration in this file.",
          ),
        });
      } else if (result.declarations.length === 1) {
        const { offset, nameLength } = result.declarations[0];
        open(snapshot, offset, nameLength);
      } else {
        const choices = result.declarations.map((declaration) => ({
          ...declaration,
          ...model.getPositionAt(declaration.offset),
        }));
        show({
          kind: "choices",
          snapshot,
          choices,
          truncated: result.truncated,
        });
      }
    } catch {
      if (isCurrent())
        show({
          kind: "alert",
          message: tr(
            "カスタムメディアを検索できませんでした。",
            "Could not search for custom media.",
          ),
        });
    }
  }

  if (!enabled) return {};
  return {
    toolbar: (
      <FileAction terms="カスタムメディアの宣言を探す Find custom media declarations CSS PostCSS @custom-media">
        <button
          type="button"
          className={`${editorAction} max-w-full !h-auto min-h-[25px]`}
          title={title}
          aria-label={title}
          aria-expanded={panelOpen}
          onClick={() => (shown ? close() : void search())}
        >
          <Search size={14} aria-hidden="true" />
          <span
            data-file-action-label
            className="@max-[640px]:sr-only wrap-anywhere"
          >
            {title}
          </span>
        </button>
      </FileAction>
    ),
    panel: shown && (
      <section
        ref={panel}
        aria-label={title}
        className={editorPanel}
        tabIndex={-1}
      >
        <div className="bar flex-wrap justify-between">
          {shown.kind === "choices" && (
            <h2 className="m-0 min-w-0 text-xs font-semibold wrap-anywhere">
              {tr("宣言候補", "Declarations")}
            </h2>
          )}
          <button
            type="button"
            className={`${editorAction} ms-auto shrink-0`}
            onClick={close}
          >
            {tr("閉じる", "Close")}
          </button>
        </div>
        {shown.kind === "choices" && shown.truncated && (
          <output className="block">
            {tr(
              `先頭の ${shown.choices.length} 件を表示しています。`,
              `Showing the first ${shown.choices.length} matches.`,
            )}
          </output>
        )}
        {shown.kind === "choices" ? (
          <ul className="m-0 list-none p-0">
            {shown.choices.map(
              ({ offset, nameLength, preview, lineNumber, column }) => (
                <li key={offset}>
                  <button
                    type="button"
                    className={`${editorAction} max-w-full !h-auto min-h-[25px] flex-wrap whitespace-normal text-left wrap-anywhere`}
                    onClick={() => open(shown.snapshot, offset, nameLength)}
                  >
                    <span>
                      {lineNumber}:{column}
                    </span>
                    <code className="min-w-0 whitespace-pre-wrap wrap-anywhere">
                      {preview}
                    </code>
                  </button>
                </li>
              ),
            )}
          </ul>
        ) : shown.kind === "alert" ? (
          <p role="alert" className={editorError}>
            {shown.message}
          </p>
        ) : (
          <output>{shown.message}</output>
        )}
      </section>
    ),
  };
}
