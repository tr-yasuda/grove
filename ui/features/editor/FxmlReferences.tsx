import { restoreFileActionFocus } from "./FileActionBar.tsx";
import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";

const MAX_FXML_BUFFER_CODE_UNITS = 512 * 1024;

type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  navigation?: AbortController;
};
type View =
  | Awaited<ReturnType<typeof call<"fxmlReferences">>>
  | { kind: "loading" | "failed" };

export function useFxmlReferences(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string | undefined,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<View>();
  const [failure, setFailure] = useState("");
  const current = useRef<Request>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const offered = enabled && /\.fxml$/i.test(path);
  const visible = offered && view !== undefined;
  const title = tr("FXML の参照", "FXML references");

  const cancel = useCallback(() => {
    const request = current.current;
    current.current = undefined;
    request?.navigation?.abort();
    if (request?.pending)
      void call("cancelFxmlReferences", session, request.pending).catch(
        () => {},
      );
  }, [session]);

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
    if (length > MAX_FXML_BUFFER_CODE_UNITS) {
      setView({ kind: "tooLarge" });
      return;
    }
    const pending = crypto.randomUUID();
    const request: Request = { model, version: model.getVersionId(), pending };
    current.current = request;
    setView({ kind: "loading" });
    try {
      const result = await call(
        "fxmlReferences",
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
      if (stillCurrent(request) && !navigation.signal.aborted)
        setFailure(message);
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
        {view.kind === "references" ? (
          <ul className="list-none space-y-1 ps-0">
            <li>
              <ReferenceButton
                label={`fx:controller="${view.controller}"`}
                location={view.location}
                open={goTo}
              />
            </li>
            {view.actions.map((action, index) => {
              const label = `${action.element}${action.id ? ` (${action.id})` : ""} onAction="#${action.name}"`;
              return (
                <li key={index}>
                  {action.kind === "found" ? (
                    <ReferenceButton
                      label={label}
                      location={action.location}
                      open={goTo}
                    />
                  ) : (
                    <p className="mx-[5px] my-0">
                      <code>{label}</code>
                      <span className="block text-grove-dim">
                        {actionMessage(action.kind)}
                      </span>
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <output className="block">{message(view)}</output>
        )}
        {failure && (
          <p role="alert" className={editorError}>
            {failure}
          </p>
        )}
      </section>
    ),
  };
}

function ReferenceButton({
  label,
  location,
  open,
}: {
  label: string;
  location: WorktreeLocation;
  open: (location: WorktreeLocation) => Promise<void>;
}) {
  return (
    <button
      className={`${editorAction} !block !h-auto min-h-[25px] max-w-full text-left whitespace-normal wrap-anywhere`}
      type="button"
      onClick={() => void open(location)}
    >
      <code>{label}</code>
      <span className="block text-grove-dim">
        {location.path}
        {tr(`（${location.line} 行）`, ` (line ${location.line})`)}
      </span>
    </button>
  );
}

function actionMessage(kind: "ambiguous" | "missing" | "unresolved") {
  switch (kind) {
    case "ambiguous":
      return tr(
        "同名のメソッドが複数あります。",
        "Multiple methods have this name.",
      );
    case "missing":
      return tr(
        "コントローラーに対応するメソッドがありません。",
        "No matching method in the controller.",
      );
    case "unresolved":
      return tr(
        "メソッドの引数、公開範囲、または継承先を確認してください。",
        "Check the method parameters, visibility, or superclass.",
      );
  }
}

function message(view: Exclude<View, { kind: "references" }>) {
  switch (view.kind) {
    case "loading":
      return tr("FXML の参照を調べています…", "Inspecting FXML references…");
    case "noController":
      return tr(
        "ルート要素に fx:controller がありません。",
        "The root element has no fx:controller.",
      );
    case "syntax":
      return tr(
        "FXML の構文、名前空間、コントローラー名を確認してください。DOCTYPE を使う文書は解析できません。",
        "Check the FXML syntax, namespace, and controller name. Documents with a DOCTYPE cannot be inspected.",
      );
    case "tooLarge":
      return tr(
        "512 KiB を超える FXML は解析できません。",
        "FXML files over 512 KiB cannot be inspected.",
      );
    case "tooManyActions":
      return tr(
        "onAction の参照が 512 件を超えています。",
        "More than 512 onAction references were found.",
      );
    case "projectTooLarge":
      return tr(
        "検索対象の Java ソースが 1,024 ファイルか 16 MiB を超えています。",
        "The Java source search exceeds 1,024 files or 16 MiB.",
      );
    case "incomplete":
      return tr(
        "Java ソースをすべて確認できませんでした。読み込みと構文を確認してください。",
        "Some Java sources could not be checked. Check file access and syntax.",
      );
    case "ambiguous":
      return tr(
        `${view.controller} の宣言が複数あります。`,
        `Multiple declarations match ${view.controller}.`,
      );
    case "missing":
      return tr(
        `${view.controller} が作業ツリーで見つかりません。`,
        `${view.controller} was not found in this worktree.`,
      );
    case "busy":
      return tr(
        "FXML の検索が混み合っています。再検索してください。",
        "FXML inspection is busy. Search again.",
      );
    case "cancelled":
      return tr(
        "FXML の検索を取り消しました。",
        "FXML inspection was cancelled.",
      );
    case "failed":
      return tr(
        "検索できませんでした。JDK 17 以降の java と作業ツリーを確認してください。",
        "Search failed. Check Java from JDK 17 or later and the worktree.",
      );
  }
}
