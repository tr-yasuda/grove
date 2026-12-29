import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import { call } from "../../shared/bridge.ts";
import { FolderOpen } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type {
  AngularRelatedFile,
  AngularRelatedFiles,
} from "../../../src/modules/angular/relatedFiles.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { textVersion } from "./textVersion.ts";

const angularExtensions =
  /\.(?:[cm]?[jt]s|[jt]sx|html?|svg|css|scss|sass|less|styl)$/i;

type View = AngularRelatedFiles | { kind: "loading" | "failed" };

export function useAngularRelatedFiles(
  session: string,
  path: string,
  source: string,
  editable: boolean,
  dirty: boolean,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const context = useMemo(
    () => ({ session, path, source, dirty, editable }),
    [session, path, source, dirty, editable],
  );
  const pending = useRef<AbortController | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const [result, setResult] = useState<{
    context: typeof context;
    view: View;
    error?: string;
  }>();
  const shown = result?.context === context ? result : undefined;
  const title = tr("Angular の関連ファイル", "Angular related files");
  useLayoutEffect(() => () => pending.current?.abort(), [context]);
  const close = useCallback(() => {
    pending.current?.abort();
    setResult(undefined);
    pane.current?.focus();
  }, [pane]);
  useLayoutEffect(() => {
    const results = panel.current;
    if (!results) return;
    if (shown?.view.kind === "loading") results.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close();
    }
    results.addEventListener("keydown", escape);
    return () => results.removeEventListener("keydown", escape);
  }, [shown?.view.kind, close]);

  async function search() {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    setResult({ context, view: { kind: "loading" } });
    try {
      const version = await textVersion(source);
      if (request.signal.aborted) return;
      const requestId = crypto.randomUUID();
      request.signal.addEventListener(
        "abort",
        () => {
          void call("cancelAngularRelatedFiles", session, requestId).catch(
            () => {},
          );
        },
        { once: true },
      );
      const view = await call(
        "angularRelatedFiles",
        session,
        path,
        version,
        requestId,
      );
      if (!request.signal.aborted) setResult({ context, view });
    } catch {
      if (!request.signal.aborted)
        setResult({ context, view: { kind: "failed" } });
    } finally {
      if (pending.current === request) pending.current = undefined;
    }
  }

  async function open({ location }: AngularRelatedFile) {
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    if (
      await openLocation(location, undefined, request.signal, (error) => {
        if (!request.signal.aborted)
          setResult((current) =>
            current?.context === context ? { ...current, error } : current,
          );
      })
    ) {
      setResult((current) =>
        current?.context === context ? undefined : current,
      );
    }
  }

  if (!editable) return {};
  const view = shown?.view;
  const kindLabel = {
    template: tr("テンプレート", "Template"),
    style: tr("スタイル", "Style"),
    component: tr("コンポーネント", "Component"),
  };
  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        title={
          dirty
            ? tr(
                "関連ファイルを開くには保存してください。",
                "Save the file before opening related files.",
              )
            : title
        }
        aria-label={title}
        aria-expanded={!!shown}
        onClick={() => (shown ? close() : void search())}
        disabled={dirty}
      >
        <FolderOpen size={14} aria-hidden="true" />
        <span
          data-file-action-label
          className={
            angularExtensions.test(path) ? "@max-[640px]:sr-only" : "sr-only"
          }
        >
          {title}
        </span>
      </button>
    ),
    panel: view && (
      <section
        ref={panel}
        aria-label={title}
        className={editorPanel}
        tabIndex={-1}
      >
        <div className="bar justify-end">
          <button className={editorAction} type="button" onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        {view.kind === "loading" && (
          <output>
            {tr("関連ファイルを探しています…", "Finding related files…")}
          </output>
        )}
        {view.kind === "failed" && (
          <p role="alert" className={editorError}>
            {tr(
              "関連ファイルを読み込めませんでした。",
              "Could not read related files.",
            )}
          </p>
        )}
        {view.kind === "stale" && (
          <p role="alert" className={editorError}>
            {tr(
              "ファイルが変わりました。変更を再読み込みしてから、関連ファイルを開き直してください。",
              "The file changed. Refresh changes and reopen related files.",
            )}
          </p>
        )}
        {view.kind === "results" && (
          <>
            {view.files.length === 0 && (
              <p>
                {tr(
                  "関連ファイルが見つかりませんでした。",
                  "No related files found.",
                )}
              </p>
            )}
            {view.incomplete && (
              <p>
                {tr(
                  "確認できない宣言またはファイルがあります。",
                  "Some declarations or files could not be checked.",
                )}
              </p>
            )}
            {view.files.length > 0 && (
              <ul>
                {view.files.map((file) => (
                  <li
                    key={JSON.stringify([
                      file.kind,
                      file.location.path,
                      file.component,
                      file.location.line,
                      file.location.column,
                    ])}
                    className="min-w-0"
                  >
                    <button
                      type="button"
                      className={`${editorAction} max-w-full !h-auto min-h-[25px] flex-wrap text-left wrap-anywhere`}
                      onClick={() => void open(file)}
                    >
                      <span>{kindLabel[file.kind]}</span>{" "}
                      <code>{file.location.path}</code>{" "}
                      <span className="text-grove-dim">{file.component}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {shown?.error && (
          <p role="alert" className={editorError}>
            {shown.error}
          </p>
        )}
      </section>
    ),
  };
}
