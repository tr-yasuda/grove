import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  ServletMapping,
  XmlPosition,
} from "../../../src/modules/java/servlet/descriptor.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type {
  JavaClass,
  JavaResolution,
} from "../../../src/modules/java/servlet/navigation.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { call } from "../../shared/bridge.ts";
import { tr } from "../../shared/ja.ts";
import { isCompositionKey } from "../settings/keyboard.ts";
import {
  restoreFileActionFocus,
  useDismissFileActions,
} from "./FileActionBar.tsx";
import { editorAction, editorError, editorPanel } from "./editorStyles.ts";

const MAX_WEB_XML_CODE_UNITS = 512 * 1024;

type Result =
  | Awaited<ReturnType<typeof call<"servletMappings">>>
  | { kind: "loading" | "failed" };
type Inspection = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  navigation?: AbortController;
};

export function useServletMappings(
  session: string,
  path: string,
  enabled: boolean,
  savedSource: string | undefined,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [view, setView] = useState<Result>();
  const [filter, setFilter] = useState("");
  const [failure, setFailure] = useState("");
  const [readingJava, setReadingJava] = useState(false);
  const [openingJava, setOpeningJava] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const current = useRef<Inspection>(undefined);
  const title = tr("Servlet マッピング", "Servlet mappings");
  const offered = enabled && /(?:^|\/)WEB-INF\/web\.xml$/u.test(path);
  const visible = offered && view !== undefined;

  const cancel = useCallback(() => {
    const request = current.current;
    current.current = undefined;
    request?.navigation?.abort();
    if (request?.pending)
      void call("cancelServletMappings", session, request.pending).catch(
        () => {},
      );
  }, [session]);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setView(undefined);
      setFailure("");
      setReadingJava(false);
      setOpeningJava(false);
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
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || isCompositionKey(event)) return;
      event.stopPropagation();
      close(true);
    }
    section.addEventListener("keydown", dismissOnEscape);
    searchBox.current?.focus();
    return () => {
      section.removeEventListener("keydown", dismissOnEscape);
      cancel();
      content?.dispose();
      model?.dispose();
    };
  }, [cancel, close, editing, path, visible]);

  function stillCurrent(request: Inspection) {
    return (
      current.current === request &&
      editing.current?.getModel() === request.model &&
      !request.model.isDisposed() &&
      request.model.getVersionId() === request.version
    );
  }

  async function inspect() {
    const model = editing.current?.getModel();
    if (!model) return;
    cancel();
    const request: Inspection = { model, version: model.getVersionId() };
    current.current = request;
    setFilter("");
    setFailure("");
    setReadingJava(false);
    setOpeningJava(false);
    const length = savedSource?.length ?? model.getValueLength(undefined, true);
    if (length > MAX_WEB_XML_CODE_UNITS) {
      setView({ kind: "tooLarge" });
      return;
    }
    const pending = crypto.randomUUID();
    request.pending = pending;
    setView({ kind: "loading" });
    const source = savedSource ?? model.getValue(undefined, true);
    try {
      const result = await call(
        "servletMappings",
        session,
        path,
        pending,
        source,
        false,
      );
      if (!stillCurrent(request)) return;
      setView(result);
      if (
        savedSource === undefined ||
        result.kind !== "mappings" ||
        result.java?.kind !== "notRequested"
      )
        return;

      setReadingJava(true);
      try {
        const withJava = await call(
          "servletMappings",
          session,
          path,
          pending,
          source,
          true,
        );
        if (stillCurrent(request)) setView(withJava);
      } catch {
        if (stillCurrent(request))
          setView({ ...result, java: { kind: "failed" } });
      } finally {
        if (stillCurrent(request)) setReadingJava(false);
      }
    } catch {
      if (stillCurrent(request)) setView({ kind: "failed" });
    } finally {
      request.pending = undefined;
    }
  }

  function jump({ line, column }: XmlPosition) {
    const request = current.current;
    const pane = editing.current;
    if (!pane || !request || !stillCurrent(request)) return;
    request.navigation?.abort();
    const position = { lineNumber: line, column };
    pane.setPosition(position);
    pane.revealPositionInCenter(position);
    pane.focus();
  }

  async function jumpToJava(location: WorktreeLocation) {
    const request = current.current;
    if (!request || !stillCurrent(request) || request.navigation) return;
    const navigation = new AbortController();
    request.navigation = navigation;
    setOpeningJava(true);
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
          "Java の宣言を開けませんでした。再検索してください。",
          "Could not open the Java declaration. Search again.",
        ),
      );
    } finally {
      request.navigation = undefined;
      if (stillCurrent(request)) setOpeningJava(false);
    }
  }

  if (!offered) return {};
  const query = filter.trim().toLowerCase();
  const rows =
    view?.kind === "mappings"
      ? view.rows.filter((row) =>
          searchableFields(row).some((field) =>
            field.toLowerCase().includes(query),
          ),
        )
      : [];
  const java = view?.kind === "mappings" ? view.java : undefined;
  const candidates =
    java?.kind === "resolved"
      ? new Map(java.classes.map((candidate) => [candidate.name, candidate]))
      : new Map<string, JavaClass>();
  const searchLabel = tr("マッピングを検索", "Search mappings");
  return {
    toolbar: (
      <ServletAction
        title={title}
        visible={visible}
        opener={opener}
        toggle={() => (visible ? close(true) : void inspect())}
      />
    ),
    panel: visible && (
      <section ref={panel} aria-label={title} className={editorPanel}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <input
            type="search"
            ref={searchBox}
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            className="min-w-0 flex-1 rounded border border-grove-line bg-[#121514] px-2 py-1 text-[#d6e0db]"
          />
          <button
            type="button"
            className={editorAction}
            disabled={view.kind === "loading" || readingJava}
            onClick={() => void inspect()}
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
        <p className="my-1 text-grove-dim">
          {tr(
            "この web.xml に書かれたマッピング",
            "Mappings declared in this web.xml",
          )}
        </p>
        {readingJava ? (
          <output className="block text-grove-dim">
            {tr(
              "Java ソース候補を検索しています…",
              "Finding Java source candidates…",
            )}
          </output>
        ) : (
          java &&
          java.kind !== "resolved" && (
            <output className="block text-grove-dim">
              {javaMessage(java.kind)}
            </output>
          )
        )}
        {view.kind !== "mappings" ? (
          <output className="block">{inspectionMessage(view.kind)}</output>
        ) : rows.length === 0 ? (
          <output className="block">
            {query
              ? tr("一致するマッピングがありません。", "No matching mappings.")
              : tr("Servlet マッピングがありません。", "No servlet mappings.")}
          </output>
        ) : (
          <ul className="m-0 list-none space-y-1 p-0">
            {rows.map((row) => (
              <li key={`${row.position.line}:${row.position.column}`}>
                <MappingRow
                  row={row}
                  candidates={candidates}
                  jump={jump}
                  jumpToJava={jumpToJava}
                  openingJava={openingJava}
                />
              </li>
            ))}
          </ul>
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

function ServletAction({
  title,
  visible,
  opener,
  toggle,
}: {
  title: string;
  visible: boolean;
  opener: RefObject<HTMLButtonElement | null>;
  toggle: () => void;
}) {
  const dismiss = useDismissFileActions();
  return (
    <button
      type="button"
      ref={opener}
      className={editorAction}
      aria-expanded={visible}
      onClick={() => {
        dismiss?.();
        toggle();
      }}
    >
      {title}
    </button>
  );
}

function searchableFields(row: ServletMapping) {
  const target =
    row.servlet.kind === "declared" ? row.servlet.target : undefined;
  return [
    row.pattern?.value ?? "",
    patternLabel(row),
    row.mappingName?.value ?? "",
    target && "entry" in target ? target.entry.value : "",
  ];
}

function patternLabel(row: ServletMapping) {
  if (row.pattern?.value) return row.pattern.value;
  return row.patternKind === "root"
    ? tr("空文字（コンテキストルート）", "Empty string (context root)")
    : tr("url-pattern", "url-pattern");
}

function MappingRow({
  row,
  candidates,
  jump,
  jumpToJava,
  openingJava,
}: {
  row: ServletMapping;
  candidates: ReadonlyMap<string, JavaClass>;
  jump: (position: XmlPosition) => void;
  jumpToJava: (location: WorktreeLocation) => Promise<void>;
  openingJava: boolean;
}) {
  const { servlet } = row;
  const name = servlet.kind === "declared" ? servlet.name : row.mappingName;
  const target = servlet.kind === "declared" ? servlet.target : undefined;
  const candidate =
    target?.kind === "class" ? candidates.get(target.entry.value) : undefined;
  return (
    <div className="border-t border-solid border-grove-line py-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <XmlLink
          label={patternLabel(row)}
          position={row.position}
          jump={jump}
        />
        {row.patternKind === "default" && (
          <span className="text-grove-dim">
            {tr("既定の Servlet", "Default servlet")}
          </span>
        )}
        {row.patternKind === "invalid" && (
          <span className="text-grove-dim">
            {tr("無効な URL パターン", "Invalid URL pattern")}
          </span>
        )}
        {row.patternKind === "missing" && (
          <span className="text-grove-dim">
            {tr("URL パターンがありません", "Missing URL pattern")}
          </span>
        )}
        {row.duplicatePattern && (
          <span className="text-grove-dim">
            {tr("重複する URL パターン", "Duplicate URL pattern")}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2 ps-3">
        {name && (
          <XmlLink
            label={`servlet-name ${name.value}`}
            position={name}
            jump={jump}
          />
        )}
        {target && "entry" in target && (
          <XmlLink
            label={`${target.kind === "jsp" || target.kind === "invalidJsp" ? "jsp-file" : "servlet-class"} ${target.entry.value}`}
            position={target.entry}
            jump={jump}
          />
        )}
        <span className="text-grove-dim">{servletMessage(row)}</span>
      </div>
      {candidate?.kind === "found" ? (
        <div className="ps-3">
          <button
            type="button"
            className={`${editorAction} block! h-auto! min-h-[25px] max-w-full text-left whitespace-normal wrap-anywhere aria-disabled:opacity-55`}
            onClick={() => void jumpToJava(candidate.location)}
            aria-disabled={openingJava}
          >
            <span>{tr("Java ソース候補", "Java source candidate")}</span>
            <span className="text-grove-dim">
              {tr(
                ` ${candidate.location.line} 行`,
                ` line ${candidate.location.line}`,
              )}
            </span>
            <code className="block">{candidate.location.path}</code>
          </button>
        </div>
      ) : (
        candidate && (
          <div className="ps-4 text-grove-dim">
            {candidate.kind === "missing"
              ? tr(
                  "同じモジュールに Java ソースが見つかりません。",
                  "No Java source found in this module.",
                )
              : tr(
                  "同じモジュールに同名の Java 型が複数あります。",
                  "Multiple Java types in this module have that name.",
                )}
          </div>
        )
      )}
    </div>
  );
}

function servletMessage({ servlet }: ServletMapping) {
  switch (servlet.kind) {
    case "invalidDeclaration":
      return tr(
        "Servlet 宣言の名前の指定が複数あります",
        "The servlet declaration specifies multiple names",
      );
    case "invalidName":
      return tr("無効な servlet-name", "Invalid servlet-name");
    case "missing":
      return tr(
        "この web.xml には宣言がありません",
        "No declaration in this web.xml",
      );
    case "duplicate":
      return tr(
        "同名の Servlet 宣言が複数あります",
        "Multiple servlet declarations have this name",
      );
    case "declared":
      switch (servlet.target.kind) {
        case "class":
          return null;
        case "jsp":
          return "JSP";
        case "missing":
          return tr(
            "この宣言にはクラスや JSP の指定がありません",
            "This declaration specifies no class or JSP",
          );
        case "invalid":
          return tr(
            "クラスと JSP の指定を確認してください",
            "Check the class and JSP declarations",
          );
        case "invalidClass":
          return tr("無効なクラス名", "Invalid class name");
        case "invalidJsp":
          return tr("無効な JSP のパス", "Invalid JSP path");
      }
  }
}

function javaMessage(kind: Exclude<JavaResolution["kind"], "resolved">) {
  switch (kind) {
    case "outsideRoot":
      return tr(
        "Java は src/main/webapp/WEB-INF/web.xml から検索できます。",
        "Java search is available from src/main/webapp/WEB-INF/web.xml.",
      );
    case "notRequested":
      return tr(
        "Java を検索するには、web.xml を保存して再検索してください。",
        "Save web.xml and search again to find Java sources.",
      );
    case "sourceChanged":
      return tr(
        "保存版が変わりました。「変更を再読み込み」を押して再検索してください。",
        "The saved file changed. Refresh changes and search again.",
      );
    case "jdk":
      return tr(
        "Java 候補の検索には JDK 17 以降の java が必要です。",
        "Finding Java candidates requires Java from JDK 17 or later.",
      );
    case "projectTooLarge":
      return tr(
        "Java ソースが検索の上限を超えています。",
        "Java sources exceed the search limit.",
      );
    case "timeout":
      return tr(
        "Java ソースの解析が時間内に終わりませんでした。",
        "Java source analysis timed out.",
      );
    case "outputLimit":
      return tr(
        "Java の解析結果が上限を超えています。",
        "The Java analysis output exceeds the limit.",
      );
    case "incomplete":
      return tr(
        "Java ソースの読み込みと構文を確認してください。",
        "Check Java source access and syntax.",
      );
    case "busy":
      return tr(
        "Java の検索が混み合っています。再検索してください。",
        "Java search is busy. Search again.",
      );
    case "cancelled":
      return tr("Java の検索を取り消しました。", "Java search was cancelled.");
    case "failed":
      return tr(
        "Java の検索に失敗しました。JDK と作業ツリーを確認してください。",
        "Java search failed. Check the JDK and worktree.",
      );
  }
}

function XmlLink({
  label,
  position,
  jump,
}: {
  label: string;
  position: XmlPosition;
  jump: (position: XmlPosition) => void;
}) {
  return (
    <button
      type="button"
      className={`${editorAction} h-auto! min-h-[25px] max-w-full text-left whitespace-normal wrap-anywhere`}
      onClick={() => jump(position)}
    >
      <code className="whitespace-pre-wrap">{label}</code>
      <span className="shrink-0 text-grove-dim">
        {tr(`${position.line} 行`, `line ${position.line}`)}
      </span>
    </button>
  );
}

function inspectionMessage(kind: Exclude<Result["kind"], "mappings">) {
  switch (kind) {
    case "loading":
      return tr("マッピングを読み込んでいます…", "Reading servlet mappings…");
    case "syntax":
      return tr("XML の構文を確認してください。", "Check the XML syntax.");
    case "doctype":
      return tr(
        "DOCTYPE を使う XML は解析できません。",
        "XML with a DOCTYPE cannot be inspected.",
      );
    case "notWebApp":
      return tr(
        "web-app の名前空間とルート要素を確認してください。",
        "Check the web-app namespace and root element.",
      );
    case "tooLarge":
      return tr(
        "512 KiB を超える web.xml は解析できません。",
        "web.xml files over 512 KiB cannot be inspected.",
      );
    case "tooMany":
      return tr(
        "マッピングが 512 件を超えています。",
        "More than 512 mappings were found.",
      );
    case "failed":
      return tr(
        "マッピングを読み込めませんでした。開き直してください。",
        "Could not read the mappings. Open the list again.",
      );
  }
}
