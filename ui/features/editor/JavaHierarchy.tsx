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
import { Modal } from "../../shared/Modal.tsx";
import { isCompositionKey } from "../settings/keyboard.ts";
import { restoreFileActionFocus } from "./FileActionBar.tsx";
import { savedModelOffset } from "./lineEndings.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { JavaHierarchyDiagram } from "./JavaHierarchyDiagram.tsx";
import { JavaMethodHierarchyResults } from "./JavaMethodHierarchyResults.tsx";

export type JavaHierarchySearch = Awaited<
  ReturnType<typeof call<"javaHierarchy">>
>;
export type JavaHierarchyGraph = Extract<
  JavaHierarchySearch,
  { kind: "hierarchy" }
>;
type JavaMethodHierarchySearch = Awaited<
  ReturnType<typeof call<"javaMethodHierarchy">>
>;
export type JavaMethodHierarchy = Extract<
  JavaMethodHierarchySearch,
  { kind: "methods" }
>;
type SearchResult = JavaHierarchySearch | JavaMethodHierarchySearch;
type Result = SearchResult | { kind: "loading" | "unsaved" | "failed" };
type Mode = "type" | "method";
type Declaration =
  | JavaHierarchyGraph["declarations"][number]
  | JavaMethodHierarchy["descendants"][number]["type"];
type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: {
    operation: "cancelJavaHierarchy" | "cancelJavaMethodHierarchy";
    id: string;
  };
  opening?: AbortController;
};

const MAX_SOURCE_CODE_UNITS = 512 * 1024;
const MIN_INLINE_METHOD_PANEL_WIDTH_PX = 360;
const hierarchyTitle = {
  type: tr("Java の型階層", "Java type hierarchy"),
  method: tr("Java のメソッド階層", "Java method hierarchy"),
};

export function useJavaHierarchy(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string | undefined,
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  editorHost: RefObject<HTMLDivElement | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<{
    session: string;
    path: string;
    source?: string;
    mode: Mode;
    result: Result;
  }>();
  const [failure, setFailure] = useState("");
  const [opening, setOpening] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const active = useRef<Request>(undefined);
  const runningAnalysis = useRef<Promise<SearchResult>>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const offered =
    enabled &&
    /(?:^|\/)src\/main\/java\/.+\.java$/u.test(path) &&
    !/(?:^|\/)module-info\.java$/u.test(path);
  const visibleView =
    offered &&
    view?.session === session &&
    view.path === path &&
    view.source === savedSource
      ? view
      : undefined;
  const visible = visibleView !== undefined;
  const mode = visibleView?.mode;
  const result = visibleView?.result;
  const methodsVisible = mode === "method";
  const inDialog = methodsVisible && narrow;

  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    request?.opening?.abort();
    const pending = request?.pending;
    if (pending)
      void call(pending.operation, session, pending.id).catch(() => {});
  }, [session]);

  const close = useCallback(
    (restore: boolean) => {
      cancel();
      setView(undefined);
      setOpening(false);
      if (restore) {
        const trigger = opener.current;
        if (panel.current?.closest("dialog[open]"))
          queueMicrotask(() => restoreFileActionFocus(trigger));
        else restoreFileActionFocus(trigger);
      }
    },
    [cancel],
  );

  useLayoutEffect(() => {
    if (!visible) return;
    const editor = editorRef.current;
    const content = editor?.onDidChangeModelContent(() => close(false));
    const model = editor?.onDidChangeModel(() => close(false));
    return () => {
      cancel();
      content?.dispose();
      model?.dispose();
    };
  }, [cancel, close, editorRef, path, visible]);

  useLayoutEffect(() => {
    const host = editorHost.current;
    if (!methodsVisible || !host) return;
    const updateWidth = () => {
      const width = host.clientWidth;
      setNarrow(width > 0 && width < MIN_INLINE_METHOD_PANEL_WIDTH_PX);
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(host);
    return () => observer.disconnect();
  }, [editorHost, methodsVisible]);

  useLayoutEffect(() => {
    const section = panel.current;
    if (!mode || !section) return;
    if (!inDialog) section.focus();
    function dismiss(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (inDialog) event.preventDefault();
      if (isCompositionKey(event)) return;
      event.stopPropagation();
      close(true);
    }
    section.addEventListener("keydown", dismiss);
    return () => section.removeEventListener("keydown", dismiss);
  }, [mode, inDialog, close]);

  function current(request: Request) {
    return (
      active.current === request &&
      editorRef.current?.getModel() === request.model &&
      request.model.getVersionId() === request.version
    );
  }

  async function search(mode: Mode) {
    const editor = editorRef.current;
    const model = editor?.getModel();
    const cursor = editor?.getPosition();
    if (!model || !cursor) return;
    cancel();
    setFailure("");
    setOpening(false);
    const show = (result: Result) =>
      setView({ session, path, source: savedSource, mode, result });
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
      show({ kind: "sourceChanged" });
      return;
    }
    const request: Request = { model, version: model.getVersionId() };
    active.current = request;
    show({ kind: "loading" });

    // 取り消した解析の JVM が終了するまでは、次の解析が busy で拒まれる。
    const previous = runningAnalysis.current;
    if (previous) {
      await previous.catch(() => {});
      if (!current(request)) return;
    }

    const requestId = crypto.randomUUID();
    request.pending = {
      operation:
        mode === "method" ? "cancelJavaMethodHierarchy" : "cancelJavaHierarchy",
      id: requestId,
    };
    try {
      const analysis = call(
        mode === "method" ? "javaMethodHierarchy" : "javaHierarchy",
        session,
        path,
        requestId,
        savedSource,
        offset,
      );
      runningAnalysis.current = analysis;
      const found = await analysis;
      if (current(request)) show(found);
    } catch {
      if (current(request)) show({ kind: "failed" });
    } finally {
      request.pending = undefined;
      runningAnalysis.current = undefined;
    }
  }

  async function open(target: Declaration) {
    const request = active.current;
    if (
      !request ||
      !current(request) ||
      request.opening ||
      failure ||
      (result?.kind !== "hierarchy" && result?.kind !== "methods")
    )
      return;
    const navigation = new AbortController();
    request.opening = navigation;
    setOpening(true);
    const report = (message: string) => {
      if (current(request) && !navigation.signal.aborted) setFailure(message);
    };
    const { path, line, column, version } = target;
    try {
      if (
        (await openLocation(
          {
            session,
            path,
            version,
            line,
            column,
            javaSnapshot: result.javaSnapshot,
          },
          undefined,
          navigation.signal,
          report,
        )) &&
        current(request)
      )
        close(false);
    } catch {
      report(
        result.kind === "methods"
          ? tr(
              "宣言を開けませんでした。メソッド階層を更新してください。",
              "Could not open the declaration. Refresh the method hierarchy.",
            )
          : tr(
              "宣言を開けませんでした。型階層を更新してください。",
              "Could not open the declaration. Refresh the type hierarchy.",
            ),
      );
    } finally {
      request.opening = undefined;
      if (current(request)) setOpening(false);
    }
  }

  if (!offered) return {};

  function action(actionMode: Mode) {
    const expanded = mode === actionMode;
    return (
      <button
        type="button"
        className={editorAction}
        aria-expanded={expanded}
        onClick={(event) => {
          if (expanded) {
            close(true);
            return;
          }
          opener.current = event.currentTarget;
          void search(actionMode);
        }}
      >
        {hierarchyTitle[actionMode]}
      </button>
    );
  }

  const content = mode && result && (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={hierarchyTitle[mode]}
      className={
        inDialog
          ? "dialog w-[min(680px,calc(100vw-1.5rem))]! wrap-anywhere px-[14px]! py-[9px]! text-sm"
          : editorPanel
      }
      data-dialog-initial-focus={inDialog ? true : undefined}
    >
      <div className="sticky -top-[9px] z-10 -mx-[14px] -mt-[9px] flex flex-wrap items-center justify-between gap-x-2 bg-[#141b18] px-[14px] py-2">
        <h2 className="m-0 font-semibold text-[#c3d2cb]">
          {hierarchyTitle[mode]}
        </h2>
        <div className="flex gap-1">
          <button
            type="button"
            className={editorAction}
            disabled={opening || result.kind === "loading"}
            onClick={() => void search(mode)}
          >
            {tr("更新", "Refresh")}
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
      {result.kind === "hierarchy" ? (
        <JavaHierarchyDiagram
          graph={result}
          open={open}
          disabled={opening || !!failure}
        />
      ) : result.kind === "methods" ? (
        <JavaMethodHierarchyResults
          hierarchy={result}
          open={open}
          disabled={opening || !!failure}
        />
      ) : (
        <output className="block py-1">
          {message(mode, result.kind, inDialog)}
        </output>
      )}
    </section>
  );

  return {
    typeAction: action("type"),
    methodAction: action("method"),
    panel: inDialog ? (
      <Modal title={hierarchyTitle.method} close={() => close(true)}>
        {content}
      </Modal>
    ) : (
      content
    ),
  };
}

function message(
  mode: Mode,
  kind: Exclude<Result["kind"], "hierarchy" | "methods">,
  inDialog: boolean,
) {
  const name = mode === "method" ? "メソッド階層" : "型階層";
  const nameEn = mode === "method" ? "method hierarchy" : "type hierarchy";
  switch (kind) {
    case "loading":
      return tr(`Java の${name}を解析中…`, `Analyzing the Java ${nameEn}…`);
    case "unsaved":
      if (inDialog)
        return tr(
          "閉じてからファイルを保存し、もう一度開いてください。",
          "Close the dialog, save the file, then reopen the method hierarchy.",
        );
      return tr(
        `ファイルを保存してから${name}を開いてください。`,
        `Save the file before opening the ${nameEn}.`,
      );
    case "sourceChanged":
      if (inDialog)
        return tr(
          "表示中の本文と保存版が一致しません。閉じてから変更を再読み込みし、もう一度開いてください。",
          "The displayed source differs from the saved file. Close the dialog, refresh changes, then reopen the method hierarchy.",
        );
      return tr(
        "表示中の本文と保存版が一致しません。変更を再読み込みしてから更新してください。",
        "The displayed source differs from the saved file. Refresh changes before updating the hierarchy.",
      );
    case "no-type":
      return tr(
        "型宣言にカーソルを置いて更新してください。",
        "Place the cursor in a type declaration and refresh.",
      );
    case "no-method": {
      const header =
        "トップレベル型またはメンバー型にある static・private 以外のインスタンスメソッドの宣言ヘッダー";
      const headerEn =
        "the declaration header of a non-static, non-private instance method in a top-level or member type";
      return inDialog
        ? tr(
            `閉じてから、${header}にカーソルを置き、もう一度開いてください。`,
            `Close the dialog, place the cursor in ${headerEn}, then reopen the method hierarchy.`,
          )
        : tr(
            `${header}にカーソルを置いて更新してください。`,
            `Place the cursor in ${headerEn} and refresh.`,
          );
    }
    case "syntax":
      if (inDialog)
        return tr(
          "同じモジュールに Java の構文エラーがあります。閉じてから修正し、もう一度開いてください。",
          "This module has Java syntax errors. Close the dialog, fix the errors, then reopen the method hierarchy.",
        );
      return tr(
        "同じモジュールに Java の構文エラーがあります。修正してから更新してください。",
        "Fix the Java syntax errors in this module and refresh.",
      );
    case "unverified":
      if (mode === "method")
        return tr(
          "重複した宣言や Java のエラーがあるためメソッドの関係を確認できませんでした。",
          "Could not verify method relationships because of duplicate declarations or Java errors.",
        );
      return tr(
        "同名の型宣言や Java のエラーがあるため型の関係を確認できませんでした。",
        "Could not verify type relationships because of duplicate declarations or Java errors.",
      );
    case "outsideRoot":
    case "projectMissingDirectory":
      return tr(
        "このモジュールの src/main/java を確認できませんでした。",
        "Could not verify src/main/java in this module.",
      );
    case "incomplete":
      return tr(
        "同じモジュールの Java をすべて読み取れませんでした。",
        "Some Java sources in this module could not be read.",
      );
    case "tooLarge":
      return tr(
        "表示中の Java ファイルが 512 KiB を超えています。",
        "The displayed Java file exceeds 512 KiB.",
      );
    case "projectTooLarge":
      return tr(
        "同じモジュールの Java ソースが 1,024 ファイルまたは 16 MiB を超えています。",
        "This module exceeds 1,024 Java files or 16 MiB of Java source.",
      );
    case "busy":
      return tr(
        "Java の階層を解析中です。完了後に更新してください。",
        "A Java hierarchy is being analyzed. Try again after it finishes.",
      );
    case "cancelled":
      return tr("解析を取り消しました。", "Analysis cancelled.");
    case "jdk":
      return tr(
        `${name}を開くには Grove の起動環境に JDK 17 以降が必要です。`,
        `Add JDK 17 or later to Grove’s launch environment to use the ${nameEn}.`,
      );
    case "timeout":
      return tr(
        `時間内に${name}を解析できませんでした。もう一度更新してください。`,
        `The ${nameEn} analysis timed out. Refresh to try again.`,
      );
    case "outputLimit":
      return tr(
        `解析結果が上限を超えたため${name}を表示できませんでした。`,
        `The analysis output exceeded the limit for displaying the ${nameEn}.`,
      );
    case "failed":
      return tr(
        `${name}を解析できませんでした。作業ツリーと JVM の起動環境を確認してください。`,
        `Could not analyze the ${nameEn}. Check the worktree and JVM launch environment.`,
      );
  }
}
