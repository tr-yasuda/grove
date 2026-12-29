import { FileAction } from "./FileActionBar.tsx";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { editor } from "monaco-editor/editor/editor.api.js";
import type {
  AngularJsControllerSearch,
  CustomElementSearch,
  HtmlRegistrationKind,
} from "../../../src/modules/editor/htmlRegistrationContract.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import { call } from "../../shared/bridge.ts";
import { Code, FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { textVersion } from "./textVersion.ts";

type Results =
  | CustomElementSearch
  | AngularJsControllerSearch
  | { kind: "loading" | "failed" };

const registrations = ["customElement", "angularJsController"] as const;
const MAX_HTML_CODE_UNITS = 512 * 1024;

export function useHtmlRegistrationSearch(
  session: string,
  path: string,
  savedSource: string,
  enabled: boolean,
  pane: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const context = useMemo(
    () => ({ session, path, savedSource, enabled }),
    [session, path, savedSource, enabled],
  );
  const pending = useRef<AbortController | undefined>(undefined);
  const opening = useRef<AbortController | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const [result, setResult] = useState<{
    context: typeof context;
    registration: HtmlRegistrationKind;
    view: Results;
    error?: string;
  }>();
  const shown = result?.context === context ? result : undefined;
  const view = shown?.view;
  const actions: Record<
    HtmlRegistrationKind,
    { names: [string, string]; icon: typeof Code }
  > = {
    customElement: {
      names: ["カスタム要素の登録を探す", "Find custom element registrations"],
      icon: Code,
    },
    angularJsController: {
      names: [
        "AngularJS のコントローラーを探す",
        "Find AngularJS controller registrations",
      ],
      icon: FileCode2,
    },
  };
  const close = useCallback(() => {
    pending.current?.abort();
    setResult(undefined);
    pane.current?.focus();
  }, [pane]);

  useLayoutEffect(() => () => pending.current?.abort(), [context]);
  useLayoutEffect(() => {
    const results = panel.current;
    if (!results) return;
    if (view?.kind === "loading" || view?.kind === "sourceTooLarge")
      results.focus();
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close();
    }
    results.addEventListener("keydown", escape);
    return () => results.removeEventListener("keydown", escape);
  }, [shown?.registration, view?.kind, close]);

  async function search(registration: HtmlRegistrationKind) {
    const active = pane.current;
    const model = active?.getModel();
    const position = active?.getPosition();
    if (
      !active ||
      !model ||
      !position ||
      active.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    function invalidate() {
      request.abort();
      setResult(undefined);
    }
    const listeners = [
      model.onDidChangeContent(invalidate),
      active.onDidChangeCursorPosition(invalidate),
      active.onDidChangeModel(invalidate),
      active.onDidCompositionStart(invalidate),
    ];
    request.signal.addEventListener(
      "abort",
      () => {
        for (const listener of listeners) listener.dispose();
      },
      { once: true },
    );
    const show = (view: Results) => {
      if (!request.signal.aborted) setResult({ context, registration, view });
    };
    if (model.getValueLength() > MAX_HTML_CODE_UNITS) {
      show({ kind: "sourceTooLarge" });
      return;
    }
    show({ kind: "loading" });
    try {
      const source = model.getValue();
      const cursor = model.getOffsetAt(position);
      const version = await textVersion(savedSource);
      if (request.signal.aborted) return;
      const id = crypto.randomUUID();
      const operation =
        registration === "customElement"
          ? "findCustomElementRegistrations"
          : "findAngularJsControllers";
      const cancelOperation =
        registration === "customElement"
          ? "cancelCustomElementSearch"
          : "cancelAngularJsControllerSearch";
      function cancel() {
        void call(cancelOperation, session, id).catch(() => {});
      }
      request.signal.addEventListener("abort", cancel, { once: true });
      try {
        show(
          await call(operation, session, id, {
            path,
            version,
            source,
            cursor,
          }),
        );
      } finally {
        request.signal.removeEventListener("abort", cancel);
      }
    } catch {
      show({ kind: "failed" });
    }
  }

  async function open(location: WorktreeLocation) {
    const request = pending.current;
    if (!request || request.signal.aborted) return;
    opening.current?.abort();
    const selection = new AbortController();
    opening.current = selection;
    const signal = AbortSignal.any([request.signal, selection.signal]);
    function report(error: string) {
      if (!signal.aborted)
        setResult((current) =>
          current?.context === context ? { ...current, error } : current,
        );
    }
    try {
      if (
        (await openLocation(location, undefined, signal, report)) &&
        !signal.aborted
      ) {
        request.abort();
        setResult(undefined);
      }
    } catch {
      report(
        tr(
          "移動先を確認できませんでした。",
          "Could not verify the destination.",
        ),
      );
    }
  }

  if (!enabled) return {};
  return {
    toolbar: registrations.map((registration) => {
      const { names, icon: Icon } = actions[registration];
      const title = tr(...names);
      const expanded = shown?.registration === registration;
      return (
        <FileAction key={registration} terms={names.join(" ")}>
          <button
            type="button"
            className={`${editorAction} aria-expanded:bg-[#29342e]`}
            title={title}
            aria-label={title}
            aria-expanded={expanded}
            onClick={() => (expanded ? close() : void search(registration))}
          >
            <Icon size={14} aria-hidden="true" />
            {registration === "angularJsController" ? (
              <>
                <span
                  data-file-action-abbreviation
                  className="@max-[360px]:sr-only"
                >
                  AngularJS
                </span>
                <span data-file-action-label className="sr-only">
                  {title}
                </span>
              </>
            ) : (
              <span data-file-action-label className="@max-[640px]:sr-only">
                {title}
              </span>
            )}
          </button>
        </FileAction>
      );
    }),
    panel: shown && view && (
      <section
        ref={panel}
        aria-label={tr(...actions[shown.registration].names)}
        aria-busy={view.kind === "loading"}
        className={editorPanel}
        tabIndex={-1}
      >
        <div className="bar flex-wrap justify-between">
          {view.kind === "matches" && (
            <code className="min-w-0 wrap-anywhere">
              {"tag" in view ? view.tag : view.controller}
            </code>
          )}
          {view.kind !== "loading" && (
            <button
              type="button"
              className={`${editorAction} ms-auto`}
              onClick={() => void search(shown.registration)}
            >
              {tr("再検索", "Search again")}
            </button>
          )}
          <button type="button" className={editorAction} onClick={close}>
            {tr("閉じる", "Close")}
          </button>
        </div>
        <div aria-live="polite">
          {view.kind === "loading" && (
            <output>
              {tr("登録を探しています…", "Finding registrations…")}
            </output>
          )}
          {view.kind === "noTag" && (
            <p>
              {tr(
                "カスタム要素のタグ名にカーソルを置いてください。",
                "Place the cursor on a custom element tag name.",
              )}
            </p>
          )}
          {view.kind === "missing" && (
            <p>
              {tr(
                "ng-controller のコントローラー名にカーソルを置いてください。",
                "Place the cursor on the controller name in ng-controller.",
              )}
            </p>
          )}
          {view.kind === "sourceTooLarge" && (
            <p role="alert" className={editorError}>
              {tr(
                "HTML の本文が検索上限を超えています。",
                "The HTML document exceeds the search limit.",
              )}
            </p>
          )}
          {view.kind === "failed" && (
            <p role="alert" className={editorError}>
              {tr(
                "登録を検索できませんでした。",
                "Could not find registrations.",
              )}
            </p>
          )}
          {view.kind === "matches" && !view.locations.length && (
            <p>
              {tr(
                "検索したファイルに該当する登録はありません。",
                "No matching registrations in the files searched.",
              )}
            </p>
          )}
          {view.kind === "matches" && view.incomplete && (
            <p>
              {tr(
                "検索できなかったファイルがあるか、検索上限に達しました。",
                "Some files could not be searched, or the search limit was reached.",
              )}
            </p>
          )}
          {shown?.error && (
            <p role="alert" className={editorError}>
              {shown.error}
            </p>
          )}
        </div>
        {view.kind === "matches" && view.locations.length > 0 && (
          <ul className="m-0 list-none p-0">
            {view.locations.map((location) => {
              const label = `${location.path}:${location.line}:${location.column}`;
              return (
                <li key={label}>
                  <button
                    type="button"
                    className={`${editorAction} max-w-full !h-auto min-h-[25px] text-left whitespace-normal wrap-anywhere`}
                    onClick={() => void open(location)}
                  >
                    {label}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    ),
  };
}
