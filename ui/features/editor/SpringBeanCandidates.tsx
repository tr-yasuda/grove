import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import {
  restoreFileActionFocus,
  useDismissFileActions,
} from "./FileActionBar.tsx";
import { savedModelOffset } from "./lineEndings.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";

const MAX_SOURCE_CODE_UNITS = 512 * 1024;
type Search = Awaited<ReturnType<typeof call<"springBeanCandidates">>>;
type Candidate = Extract<Search, { kind: "matches" }>["candidates"][number];
type Result =
  | Search
  | { kind: "loading" | "failed" | "unsaved" | "changedModel" };
type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  opening?: AbortController;
};
type Panel = {
  session: string;
  path: string;
  source: string | undefined;
  result: Result;
};

export function useSpringBeanCandidates(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string | undefined,
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<Panel>();
  const [failure, setFailure] = useState("");
  const [opening, setOpening] = useState(false);
  const active = useRef<Request>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const title = tr("Spring Bean の候補", "Spring bean candidates");
  const offered =
    enabled &&
    /(?:^|\/)src\/main\/java\/.+\.java$/u.test(path) &&
    !/(?:^|\/)(?:module|package)-info\.java$/u.test(path);
  const result =
    offered &&
    view?.session === session &&
    view.path === path &&
    view.source === savedSource
      ? view.result
      : undefined;
  const visible = result !== undefined;

  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    request?.opening?.abort();
    if (request?.pending)
      void call("cancelSpringBeanCandidates", session, request.pending).catch(
        () => {},
      );
  }, [session]);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setView(undefined);
      setOpening(false);
      if (restoreFocus) restoreFileActionFocus(opener.current);
    },
    [cancel],
  );

  useLayoutEffect(() => {
    const section = panel.current;
    if (!visible || !section) return;
    const pane = editorRef.current;
    const content = pane?.onDidChangeModelContent(() => close(false));
    const model = pane?.onDidChangeModel(() => close(false));
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close(true);
    }
    section.addEventListener("keydown", onEscape);
    section.focus();
    return () => {
      cancel();
      section.removeEventListener("keydown", onEscape);
      content?.dispose();
      model?.dispose();
    };
  }, [cancel, close, editorRef, path, visible]);

  function current(request: Request) {
    return (
      active.current === request &&
      editorRef.current?.getModel() === request.model &&
      request.model.getVersionId() === request.version
    );
  }

  async function search() {
    const pane = editorRef.current;
    const model = pane?.getModel();
    const cursor = pane?.getPosition();
    if (!model || !cursor) return;
    cancel();
    setFailure("");
    setOpening(false);
    const show = (result: Result) =>
      setView({ session, path, source: savedSource, result });
    if (savedSource === undefined) {
      show({ kind: "unsaved" });
      return;
    }
    if (savedSource.length > MAX_SOURCE_CODE_UNITS) {
      show({ kind: "tooLarge" });
      return;
    }
    const offset = savedModelOffset(savedSource, model, cursor);
    if (offset === undefined) {
      show({ kind: "changedModel" });
      return;
    }
    const pending = crypto.randomUUID();
    const request: Request = { model, version: model.getVersionId(), pending };
    active.current = request;
    show({ kind: "loading" });
    try {
      const found = await call(
        "springBeanCandidates",
        session,
        path,
        pending,
        savedSource,
        offset,
      );
      if (current(request)) show(found);
    } catch {
      if (current(request)) show({ kind: "failed" });
    } finally {
      request.pending = undefined;
    }
  }

  async function open(candidate: Candidate) {
    const request = active.current;
    if (
      !request ||
      !current(request) ||
      request.opening ||
      failure ||
      result?.kind !== "matches"
    )
      return;
    const navigation = new AbortController();
    request.opening = navigation;
    setOpening(true);
    const report = (message: string) => {
      if (current(request) && !navigation.signal.aborted) setFailure(message);
    };
    const { path, line, column, version } = candidate;
    try {
      if (
        await openLocation(
          {
            session,
            path,
            line,
            column,
            version,
            javaSnapshot: result.javaSnapshot,
          },
          undefined,
          navigation.signal,
          report,
        )
      ) {
        if (current(request)) close(false);
      }
    } catch {
      report(
        tr(
          "宣言を開けませんでした。再検索してください。",
          "Could not open the declaration. Search again.",
        ),
      );
    } finally {
      request.opening = undefined;
      if (current(request)) setOpening(false);
    }
  }

  if (!offered) return {};
  return {
    toolbar: (
      <SpringBeanSearchAction
        opener={opener}
        title={title}
        visible={visible}
        activate={() => (visible ? close(true) : void search())}
      />
    ),
    panel: result && (
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={title}
        className={editorPanel}
      >
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          {result.kind === "matches" && (
            <p className="m-0 min-w-0 break-all font-mono">
              {"reference" in result ? (
                <>SpEL · {result.reference}</>
              ) : (
                <>
                  {result.type} {result.name}
                  {result.qualifiers.map((value, index) => (
                    <span key={index}>
                      {" "}
                      · @Qualifier({JSON.stringify(value)})
                    </span>
                  ))}
                </>
              )}
            </p>
          )}
          <div className="ml-auto flex gap-1">
            <button
              type="button"
              className={editorAction}
              disabled={opening || result.kind === "loading"}
              onClick={() => void search()}
            >
              {tr("再検索", "Search again")}
            </button>
            <button
              type="button"
              className={editorAction}
              onClick={() => close(true)}
            >
              {tr("閉じる", "Close")}
            </button>
          </div>
        </div>
        {failure && (
          <p className={editorError} role="alert">
            {failure}
          </p>
        )}
        {result.kind === "matches" && result.candidates.length ? (
          <>
            <p className="my-1 text-grove-dim">
              {"reference" in result
                ? tr(
                    "実行時に参照する Bean は Spring の設定によって変わります。",
                    "Runtime bean resolution depends on the Spring configuration.",
                  )
                : tr(
                    "実行時の注入先は Spring の設定によって変わります。",
                    "Runtime injection depends on the Spring configuration.",
                  )}
            </p>
            <ul className="list-none space-y-1 ps-0">
              {result.candidates.map((candidate) => (
                <li
                  key={`${candidate.path}:${candidate.line}:${candidate.column}`}
                >
                  <button
                    type="button"
                    aria-disabled={opening || !!failure}
                    className={`${editorAction} !block !h-auto min-h-[25px] max-w-full whitespace-normal wrap-anywhere text-left aria-disabled:opacity-55`}
                    onClick={() => void open(candidate)}
                  >
                    <strong className="break-all">{candidate.name}</strong>
                    {" · "}
                    {candidate.kind === "bean"
                      ? "@Bean"
                      : tr("コンポーネント", "Component")}
                    {candidate.primary ? " · @Primary" : ""}
                    {candidate.fallback ? " · @Fallback" : ""}
                    {candidate.conditional ? " · @Conditional" : ""}
                    {candidate.profiles.map((profile, index) => (
                      <span key={index}>
                        {" "}
                        · @Profile({JSON.stringify(profile)})
                      </span>
                    ))}
                    <span className="block break-all text-grove-dim">
                      {candidate.path}{" "}
                      <span className="inline-block">
                        ({candidate.line}:{candidate.column})
                      </span>
                    </span>
                    {candidate.aliases.length > 0 && (
                      <span className="block break-all text-grove-dim">
                        {tr("別名", "Aliases")} {candidate.aliases.join(", ")}
                      </span>
                    )}
                    {candidate.matchedBy !== "type" && (
                      <span className="block text-grove-dim">
                        {matchLabel(candidate.matchedBy)}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <output className="block">{message(result.kind)}</output>
        )}
      </section>
    ),
  };
}

function SpringBeanSearchAction({
  opener,
  title,
  visible,
  activate,
}: {
  opener: RefObject<HTMLButtonElement | null>;
  title: string;
  visible: boolean;
  activate: () => void;
}) {
  const dismiss = useDismissFileActions();
  return (
    <button
      ref={opener}
      type="button"
      className={editorAction}
      title={title}
      aria-label={title}
      aria-expanded={visible}
      onClick={() => {
        dismiss?.();
        activate();
      }}
    >
      <span data-file-action-abbreviation className="@min-[700px]:hidden">
        Spring Bean
      </span>
      <span data-file-action-label className="hidden @min-[700px]:inline">
        {title}
      </span>
    </button>
  );
}

function matchLabel(match: Exclude<Candidate["matchedBy"], "type">) {
  switch (match) {
    case "qualifier":
      return tr("宣言の修飾子が一致", "Matched by declared qualifier");
    case "name":
      return tr("Bean 名が一致", "Matched by bean name");
    case "alias":
      return tr("別名が一致", "Matched by alias");
  }
}

function message(kind: Result["kind"]) {
  switch (kind) {
    case "matches":
      return tr(
        "同じモジュールの Java ソースに候補がありません。",
        "No candidates in this module’s Java sources.",
      );
    case "loading":
      return tr(
        "Spring Bean の候補を検索中…",
        "Searching for Spring bean candidates…",
      );
    case "unsaved":
      return tr(
        "ファイルを保存してから検索してください。",
        "Save the file before searching.",
      );
    case "changedModel":
    case "sourceChanged":
      return tr(
        "表示中の本文と保存版が一致しません。変更を再読み込みしてから検索してください。",
        "The displayed source differs from the saved file. Refresh changes and search again.",
      );
    case "no-injection":
      return tr(
        "@Autowired フィールド、Spring のコンストラクター引数、または @PreAuthorize・@PostAuthorize の @bean 名にカーソルを置いて再検索してください。",
        "Place the cursor on an @Autowired field, a Spring constructor parameter, or an @bean name in @PreAuthorize or @PostAuthorize and search again.",
      );
    case "unresolved":
      return tr(
        "検索範囲の Java ソースから型や注釈を確定できませんでした。",
        "Could not resolve types or annotations in the Java sources being searched.",
      );
    case "unsupported":
      return tr(
        "この注入点の型または注釈指定には対応していません。",
        "This injection point uses an unsupported type or annotation.",
      );
    case "syntax":
      return tr(
        "検索範囲の Java に構文エラーがあります。修正してから再検索してください。",
        "Fix the Java syntax errors in the search scope and search again.",
      );
    case "outsideRoot":
    case "projectMissingDirectory":
      return tr(
        "このモジュールの src/main/java を確認できませんでした。",
        "Could not verify src/main/java in this module.",
      );
    case "incomplete":
      return tr(
        "検索範囲の Java をすべて読み取れませんでした。ファイルを確認して再検索してください。",
        "Some Java sources could not be read. Check the files and search again.",
      );
    case "tooLarge":
      return tr(
        "検索元の Java ファイルが 512 KiB を超えています。",
        "The source Java file exceeds 512 KiB.",
      );
    case "projectTooLarge":
      return tr(
        "同じモジュールの Java ソースが 1,024 ファイルまたは 16 MiB を超えています。",
        "This module exceeds 1,024 Java files or 16 MiB of Java source.",
      );
    case "too-many":
      return tr(
        "候補が 512 件を超えています。",
        "The search found more than 512 candidates.",
      );
    case "busy":
      return tr(
        "別の Spring Bean の検索が実行中です。完了後に再検索してください。",
        "A Spring bean search is running. Try again after it finishes.",
      );
    case "cancelled":
      return tr("検索を取り消しました。", "Search cancelled.");
    case "failed":
      return tr(
        "候補の検索に失敗しました。JDK 17 以降が使えることを確認してください。",
        "Could not search for candidates. Check that JDK 17 or later is available.",
      );
  }
}
