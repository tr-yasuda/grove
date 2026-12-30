import { restoreFileActionFocus } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";

const MAX_MARKUP_BUFFER_CODE_UNITS = 512 * 1024;

type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  navigation?: AbortController;
};
type MarkupView<Result> = Result | { kind: "loading" | "failed" | "tooLarge" };

export type MarkupResultsProps<Result> = {
  view: MarkupView<Result>;
  open: (location: WorktreeLocation) => Promise<void>;
};

export function useMarkupReferences<Result extends { kind: string }>({
  session,
  path,
  offered,
  title,
  savedSource,
  editing,
  openLocation,
  search,
  cancelSearch,
  Results,
}: {
  session: string;
  path: string;
  offered: boolean;
  title: string;
  savedSource: string | undefined;
  editing: RefObject<editor.IStandaloneCodeEditor | null>;
  openLocation: OpenEditorLocation;
  search: (
    session: string,
    path: string,
    requestId: string,
    source: string,
  ) => Promise<Result>;
  cancelSearch: (session: string, requestId: string) => Promise<unknown>;
  Results: ComponentType<MarkupResultsProps<Result>>;
}) {
  const [view, setView] = useState<MarkupView<Result>>();
  const [failure, setFailure] = useState("");
  const current = useRef<Request>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const visible = offered && view !== undefined;

  const cancel = useCallback(() => {
    const request = current.current;
    current.current = undefined;
    request?.navigation?.abort();
    if (request?.pending)
      void cancelSearch(session, request.pending).catch(() => {});
  }, [cancelSearch, session]);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setView(undefined);
      setFailure("");
      if (restoreFocus) restoreFileActionFocus(opener.current);
    },
    [cancel],
  );

  useLayoutEffect(() => {
    const section = panel.current;
    if (!visible || !section) return;
    const pane = editing.current;
    const content = pane?.onDidChangeModelContent(() => close(false));
    const model = pane?.onDidChangeModel(() => close(false));
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close(true);
    }
    section.addEventListener("keydown", closeOnEscape);
    section.focus();
    return () => {
      section.removeEventListener("keydown", closeOnEscape);
      cancel();
      content?.dispose();
      model?.dispose();
    };
  }, [cancel, close, editing, path, visible]);

  function stillCurrent(request: Request) {
    return (
      current.current === request &&
      editing.current?.getModel() === request.model &&
      request.model.getVersionId() === request.version
    );
  }

  async function inspect() {
    const model = editing.current?.getModel();
    if (!model) return;
    cancel();
    setFailure("");
    panel.current?.focus();
    const length = savedSource?.length ?? model.getValueLength(undefined, true);
    if (length > MAX_MARKUP_BUFFER_CODE_UNITS) {
      setView({ kind: "tooLarge" });
      return;
    }
    const pending = crypto.randomUUID();
    const request: Request = { model, version: model.getVersionId(), pending };
    current.current = request;
    setView({ kind: "loading" });
    try {
      const result = await search(
        session,
        path,
        pending,
        savedSource ?? model.getValue(undefined, true),
      );
      if (stillCurrent(request)) setView(result);
    } catch {
      if (stillCurrent(request)) setView({ kind: "failed" });
    } finally {
      request.pending = undefined;
    }
  }

  async function goTo(location: WorktreeLocation) {
    const request = current.current;
    if (!request || !stillCurrent(request)) return;
    request.navigation?.abort();
    const navigation = new AbortController();
    request.navigation = navigation;
    setFailure("");
    const report = (message: string) => {
      if (stillCurrent(request) && !navigation.signal.aborted) {
        setFailure(message);
        if (panel.current) panel.current.scrollTop = 0;
      }
    };
    try {
      await openLocation(location, undefined, navigation.signal, report);
    } catch {
      report(
        tr(
          "宣言を開けませんでした。参照を調べ直してください。",
          "Could not open the declaration. Inspect the references again.",
        ),
      );
    }
  }

  if (!offered) return {};
  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        title={title}
        aria-expanded={visible}
        ref={opener}
        onClick={() => (visible ? close(true) : void inspect())}
      >
        {title}
      </button>
    ),
    panel: visible && (
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={title}
        className={editorPanel}
      >
        <div className="mb-1 flex gap-2">
          <button
            className={editorAction}
            type="button"
            disabled={view.kind === "loading"}
            onClick={() => void inspect()}
          >
            {tr("再検索", "Search again")}
          </button>
          <button
            className={editorAction}
            type="button"
            onClick={() => close(true)}
          >
            {tr("閉じる", "Close")}
          </button>
        </div>
        {failure && (
          <p role="alert" className={editorError}>
            {failure}
          </p>
        )}
        <Results view={view} open={goTo} />
      </section>
    ),
  };
}

export function MarkupReferenceButton({
  label,
  location,
  open,
  showColumn = false,
}: {
  label: ReactNode;
  location: WorktreeLocation;
  open: (location: WorktreeLocation) => Promise<void>;
  showColumn?: boolean;
}) {
  const { line, column } = location;
  const position =
    showColumn && column !== undefined
      ? tr(`（${line} 行 ${column} 列）`, ` (line ${line}, column ${column})`)
      : tr(`（${line} 行）`, ` (line ${line})`);
  return (
    <button
      className={`${editorAction} !block !h-auto min-h-[25px] max-w-full text-left whitespace-normal wrap-anywhere`}
      type="button"
      onClick={() => void open(location)}
    >
      <code>{label}</code>
      <span className="block text-grove-dim">
        {location.path}
        {position}
      </span>
    </button>
  );
}
