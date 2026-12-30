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
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";
import { savedModelOffset } from "./lineEndings.ts";

const MAX_SOURCE_CODE_UNITS = 512 * 1024;
type Lookup = Awaited<ReturnType<typeof call<"springPointcutDeclaration">>>;
type LookupFailure = Exclude<Lookup["kind"], "found">;
type View = {
  session: string;
  path: string;
  source: string | undefined;
  status: "searching" | "error";
  message: string;
};
type Request = {
  id: string;
  controller: AbortController;
  searching: boolean;
};

const actionTitle = () =>
  tr("ポイントカットの宣言を開く", "Open pointcut declaration");

export function useSpringPointcutDeclaration(
  session: string,
  path: string,
  enabled: boolean,
  source: string | undefined,
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<View>();
  const active = useRef<Request>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const offered =
    enabled &&
    /(?:^|\/)src\/main\/java\/.+\.java$/u.test(path) &&
    !/(?:^|\/)(?:module|package)-info\.java$/u.test(path);
  const result =
    offered &&
    view?.session === session &&
    view.path === path &&
    view.source === source
      ? view
      : undefined;
  const visible = result !== undefined;

  const cancel = useCallback(() => {
    const request = active.current;
    active.current = undefined;
    if (!request) return;
    request.controller.abort();
    if (request.searching)
      void call("cancelSpringPointcutDeclaration", session, request.id).catch(
        () => {},
      );
  }, [session]);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setView(undefined);
      if (restoreFocus) restoreFileActionFocus(opener.current);
    },
    [cancel],
  );

  useLayoutEffect(() => {
    const section = panel.current;
    if (!visible || !section) return;
    const pane = editorRef.current;
    const contentChange = pane?.onDidChangeModelContent(() => close(false));
    const modelChange = pane?.onDidChangeModel(() => close(false));
    const cursorChange = pane?.onDidChangeCursorPosition(() => close(false));
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close(true);
    }
    section.addEventListener("keydown", escape);
    section.focus();
    return () => {
      cancel();
      section.removeEventListener("keydown", escape);
      contentChange?.dispose();
      modelChange?.dispose();
      cursorChange?.dispose();
    };
  }, [cancel, close, editorRef, path, visible]);

  async function search() {
    const pane = editorRef.current;
    const cursor = pane?.getPosition();
    const model = pane?.getModel();
    if (!pane || !cursor || !model || active.current) return;
    const show = (status: View["status"], message: string) =>
      setView({ session, path, source, status, message });
    const saveFirst = tr(
      "ファイルを保存してからポイントカットの宣言を探してください。",
      "Save the file before looking up the pointcut declaration.",
    );
    if (source === undefined) {
      show("error", saveFirst);
      return;
    }
    if (source.length > MAX_SOURCE_CODE_UNITS) {
      show("error", lookupFailure("tooLarge"));
      return;
    }
    const offset = savedModelOffset(source, model, cursor);
    if (offset === undefined) {
      show("error", saveFirst);
      return;
    }

    const request = {
      id: crypto.randomUUID(),
      controller: new AbortController(),
      searching: true,
    };
    const version = model.getVersionId();
    active.current = request;
    const current = () =>
      active.current === request &&
      pane.getModel() === model &&
      model.getVersionId() === version;
    const failed = tr(
      "宣言を開けませんでした。もう一度試してください。",
      "Could not open the declaration. Try again.",
    );
    show(
      "searching",
      tr(
        "ポイントカットの宣言を検索中です。",
        "Finding the pointcut declaration…",
      ),
    );
    try {
      const found = await call(
        "springPointcutDeclaration",
        session,
        path,
        request.id,
        source,
        offset,
      );
      request.searching = false;
      if (!current()) return;
      if (found.kind !== "found") {
        show("error", lookupFailure(found.kind));
        return;
      }
      let reported = false;
      const opened = await openLocation(
        { ...found.location, session },
        found.name
          ? { before: "", match: found.name, after: "", select: true }
          : undefined,
        request.controller.signal,
        (message) => {
          if (!current()) return;
          reported = true;
          show("error", message);
        },
      );
      if (!current()) return;
      if (opened) close(false);
      else if (!reported) show("error", failed);
    } catch {
      if (current()) show("error", failed);
    } finally {
      if (active.current === request) active.current = undefined;
    }
  }

  if (!offered) return {};
  return {
    toolbar: (
      <PointcutAction
        opener={opener}
        active={visible}
        activate={() => (visible ? close(true) : void search())}
      />
    ),
    panel: result && (
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={actionTitle()}
        className={editorPanel}
      >
        {result.status === "searching" ? (
          <output className="block">{result.message}</output>
        ) : (
          <p role="alert" className={editorError}>
            {result.message}
          </p>
        )}
        <button
          className={editorAction}
          type="button"
          onClick={() => close(true)}
        >
          {result.status === "searching"
            ? tr("取り消す", "Cancel")
            : tr("閉じる", "Close")}
        </button>
      </section>
    ),
  };
}

function PointcutAction({
  opener,
  active,
  activate,
}: {
  opener: RefObject<HTMLButtonElement | null>;
  active: boolean;
  activate: () => void;
}) {
  const dismiss = useDismissFileActions();
  const title = actionTitle();
  return (
    <button
      ref={opener}
      className={editorAction}
      type="button"
      title={title}
      aria-label={title}
      aria-expanded={active}
      onClick={() => {
        dismiss?.();
        activate();
      }}
    >
      <span data-file-action-abbreviation className="@min-[700px]:hidden">
        {tr("ポイントカット", "Pointcut")}
      </span>
      <span data-file-action-label className="hidden @min-[700px]:inline">
        {title}
      </span>
    </button>
  );
}

function lookupFailure(kind: LookupFailure) {
  switch (kind) {
    case "noReference":
      return tr(
        "アドバイスまたは @Pointcut の文字列内にある、引数なしのポイントカット名にカーソルを置いてください。",
        "Place the cursor on a no-argument pointcut name in an advice or @Pointcut string.",
      );
    case "annotationUnresolved":
      return tr(
        "アドバイスまたは @Pointcut の注釈型を確認できませんでした。注釈には個別の import または完全修飾名を使い、未解決の import や継承元を確認してください。",
        "Could not verify the advice or @Pointcut annotation type. Use an explicit import or a fully qualified annotation name, and check unresolved imports and supertypes.",
      );
    case "unresolved":
      return tr(
        "同じ型または完全修飾名で指定した公開型に、一意の @Pointcut 宣言を確認できませんでした。",
        "Could not verify a unique @Pointcut declaration in this type or the fully qualified public type.",
      );
    case "syntax":
      return tr(
        "Java の構文エラーがあります。構文を修正して保存し、もう一度試してください。",
        "Java has a syntax error. Fix it, save the file, and try again.",
      );
    case "sourceChanged":
      return tr(
        "開いている Java ファイルが変わりました。「変更を再読み込み」を押してからやり直してください。",
        "The open Java file changed. Use Refresh changes and try again.",
      );
    case "busy":
      return tr(
        "Java ソースを解析中です。完了してからやり直してください。",
        "Java analysis is busy. Try again when it finishes.",
      );
    case "cancelled":
      return tr("検索を取り消しました。", "Search cancelled.");
    case "outsideRoot":
    case "projectMissingDirectory":
      return tr(
        "同じモジュールの src/main/java を確認できませんでした。",
        "Could not verify this module's src/main/java.",
      );
    case "tooLarge":
    case "projectTooLarge":
      return tr(
        "Java ソースが検索上限を超えています。",
        "The Java sources exceed the search limit.",
      );
    case "jdk":
      return tr(
        "Grove を起動する環境の PATH に JDK 17 以降の java を追加してください。",
        "Add JDK 17 or later to the PATH used to start Grove.",
      );
    case "timeout":
      return tr(
        "Java ソースの解析が時間内に終わりませんでした。",
        "Java analysis timed out.",
      );
    case "outputLimit":
      return tr(
        "Java ソースの解析結果が出力上限を超えました。",
        "Java analysis exceeded its output limit.",
      );
    case "incomplete":
      return tr(
        "読み取れない Java ファイルがあるため、宣言を確認できませんでした。",
        "Could not verify the declaration because some Java files could not be read.",
      );
  }
}
