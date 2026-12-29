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
import { restoreFileActionFocus } from "./FileActionBar.tsx";
import { savedModelOffset } from "./lineEndings.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { JavaHierarchyDiagram } from "./JavaHierarchyDiagram.tsx";

export type JavaHierarchySearch = Awaited<
  ReturnType<typeof call<"javaHierarchy">>
>;
export type JavaHierarchyGraph = Extract<
  JavaHierarchySearch,
  { kind: "hierarchy" }
>;
type Result = JavaHierarchySearch | { kind: "loading" | "unsaved" | "failed" };
type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  opening?: AbortController;
};

const MAX_SOURCE_CODE_UNITS = 512 * 1024;

export function useJavaHierarchy(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string | undefined,
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<{
    session: string;
    path: string;
    source?: string;
    result: Result;
  }>();
  const [failure, setFailure] = useState("");
  const [opening, setOpening] = useState(false);
  const active = useRef<Request>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const title = tr("Java の型階層", "Java type hierarchy");
  const offered =
    enabled &&
    /(?:^|\/)src\/main\/java\/.+\.java$/u.test(path) &&
    !/(?:^|\/)module-info\.java$/u.test(path);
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
      void call("cancelJavaHierarchy", session, request.pending).catch(
        () => {},
      );
  }, [session]);

  const close = useCallback(
    (restore: boolean) => {
      cancel();
      setView(undefined);
      setOpening(false);
      if (restore) restoreFileActionFocus(opener.current);
    },
    [cancel],
  );

  useLayoutEffect(() => {
    const section = panel.current;
    if (!visible || !section) return;
    const editor = editorRef.current;
    const content = editor?.onDidChangeModelContent(() => close(false));
    const model = editor?.onDidChangeModel(() => close(false));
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
    const editor = editorRef.current;
    const model = editor?.getModel();
    const cursor = editor?.getPosition();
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
      show({ kind: "sourceChanged" });
      return;
    }
    const pending = crypto.randomUUID();
    const request: Request = { model, version: model.getVersionId(), pending };
    active.current = request;
    show({ kind: "loading" });
    try {
      const found = await call(
        "javaHierarchy",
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

  async function open(target: JavaHierarchyGraph["declarations"][number]) {
    const request = active.current;
    if (
      !request ||
      !current(request) ||
      request.opening ||
      failure ||
      result?.kind !== "hierarchy"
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
        tr(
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
  return {
    toolbar: (
      <button
        ref={opener}
        type="button"
        className={editorAction}
        aria-expanded={visible}
        onClick={() => (visible ? close(true) : void search())}
      >
        {title}
      </button>
    ),
    panel: result && (
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={title}
        className={editorPanel}
      >
        <div className="sticky -top-[9px] z-10 -mx-[14px] -mt-[9px] flex flex-wrap items-center justify-between gap-x-2 bg-[#141b18] px-[14px] py-2">
          <h2 className="m-0 font-semibold text-[#c3d2cb]">{title}</h2>
          <div className="flex gap-1">
            <button
              type="button"
              className={editorAction}
              disabled={opening || result.kind === "loading"}
              onClick={() => void search()}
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
        ) : (
          <output className="block py-1">{message(result.kind)}</output>
        )}
      </section>
    ),
  };
}

function message(kind: Exclude<Result["kind"], "hierarchy">) {
  switch (kind) {
    case "loading":
      return tr("Java の型階層を解析中…", "Analyzing the Java type hierarchy…");
    case "unsaved":
      return tr(
        "ファイルを保存してから型階層を開いてください。",
        "Save the file before opening the type hierarchy.",
      );
    case "sourceChanged":
      return tr(
        "表示中の本文と保存版が一致しません。変更を再読み込みしてから更新してください。",
        "The displayed source differs from the saved file. Refresh changes before updating the hierarchy.",
      );
    case "no-type":
      return tr(
        "型宣言にカーソルを置いて更新してください。",
        "Place the cursor in a type declaration and refresh.",
      );
    case "syntax":
      return tr(
        "同じモジュールに Java の構文エラーがあります。修正してから更新してください。",
        "Fix the Java syntax errors in this module and refresh.",
      );
    case "unverified":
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
        "Java の型階層を解析中です。完了後に更新してください。",
        "A Java type hierarchy is being analyzed. Try again after it finishes.",
      );
    case "cancelled":
      return tr("解析を取り消しました。", "Analysis cancelled.");
    case "jdk":
      return tr(
        "型階層を開くには Grove の起動環境に JDK 17 以降が必要です。",
        "Add JDK 17 or later to Grove’s launch environment to use the type hierarchy.",
      );
    case "timeout":
      return tr(
        "時間内に型階層を解析できませんでした。もう一度更新してください。",
        "Type analysis timed out. Refresh the hierarchy to try again.",
      );
    case "outputLimit":
      return tr(
        "解析結果が上限を超えたため型階層を表示できませんでした。",
        "The analysis output exceeded the limit for displaying the type hierarchy.",
      );
    case "failed":
      return tr(
        "型階層を解析できませんでした。作業ツリーと JVM の起動環境を確認してください。",
        "Could not analyze the type hierarchy. Check the worktree and JVM launch environment.",
      );
  }
}
