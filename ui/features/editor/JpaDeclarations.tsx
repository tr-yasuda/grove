import type { editor } from "monaco-editor/editor/editor.api.js";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { JpaDeclaration } from "../../../src/modules/java/jpaDeclarations.ts";
import type {
  JpaProjectDeclaration,
  JpaProjectLocation,
} from "../../../src/modules/java/jpaProject.ts";
import { call } from "../../shared/bridge.ts";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import { editorAction, editorPanel } from "./editorStyles.ts";

const MAX_JPA_BUFFER_CODE_UNITS = 512 * 1024;

type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  navigation?: AbortController;
};
type State =
  | Awaited<ReturnType<typeof call<"jpaDeclarations">>>
  | Awaited<ReturnType<typeof call<"searchJpaDeclarations">>>
  | { kind: "idle" | "loading" | "failed" };

export function useJpaDeclarations(
  session: string,
  path: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
) {
  const [state, setState] = useState<State>();
  const [directory, setDirectory] = useState("");
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const current = useRef<Request>(undefined);
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  const canInspectFile =
    /\.(?:java|xml)$/i.test(fileName) &&
    !/^(?:module|package)-info\.java$/i.test(fileName);
  const visible = enabled && state !== undefined;

  const cancel = useCallback(() => {
    const request = current.current;
    current.current = undefined;
    request?.navigation?.abort();
    if (request?.pending)
      void call("cancelJpaInspection", request.pending).catch(() => {});
  }, []);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setState(undefined);
      setFailure("");
      if (restoreFocus) opener.current?.focus();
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
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      close(true);
    }
    section.addEventListener("keydown", dismissOnEscape);
    section.focus();
    return () => {
      cancel();
      section.removeEventListener("keydown", dismissOnEscape);
      content?.dispose();
      model?.dispose();
    };
  }, [cancel, close, editing, path, session, visible]);

  function stillCurrent(request: Request) {
    return (
      current.current === request &&
      editing.current?.getModel() === request.model &&
      !request.model.isDisposed() &&
      request.model.getVersionId() === request.version
    );
  }

  async function inspect(project: boolean) {
    const model = editing.current?.getModel();
    if (!model) return;
    cancel();
    setFailure("");
    setQuery("");
    const request: Request = { model, version: model.getVersionId() };
    current.current = request;
    const overLimit = model.getValueLength() > MAX_JPA_BUFFER_CODE_UNITS;
    if (overLimit && !project) {
      setState({ kind: "tooLarge" });
      return;
    }
    const pending = crypto.randomUUID();
    request.pending = pending;
    setState({ kind: "loading" });
    try {
      const result = project
        ? await call("searchJpaDeclarations", session, pending, {
            path,
            source: canInspectFile && !overLimit ? model.getValue() : undefined,
            directory: directory.replace(/([^/])\/+$/, "$1") || undefined,
          })
        : await call("jpaDeclarations", pending, model.getValue(), fileName);
      if (stillCurrent(request)) setState(result);
    } catch {
      if (stillCurrent(request)) setState({ kind: "failed" });
    } finally {
      request.pending = undefined;
    }
  }

  function toggle() {
    if (visible) close(true);
    else if (canInspectFile) void inspect(false);
    else setState({ kind: "idle" });
  }

  async function goTo(lineNumber: number, location?: JpaProjectLocation) {
    const request = current.current;
    const pane = editing.current;
    if (!request || !pane || !stillCurrent(request)) return;
    request.navigation?.abort();
    setFailure("");
    if (location && location.path !== path) {
      const controller = new AbortController();
      request.navigation = controller;
      try {
        await openLocation(
          {
            session,
            path: location.path,
            line: location.line,
            version: location.version,
          },
          undefined,
          controller.signal,
          (message) => {
            if (stillCurrent(request) && !controller.signal.aborted)
              setFailure(message);
          },
        );
      } catch {
        if (stillCurrent(request) && !controller.signal.aborted)
          setFailure(
            tr(
              "宣言を開けませんでした。検索し直してください。",
              "Could not open the declaration. Search again.",
            ),
          );
      }
      return;
    }
    if (lineNumber > request.model.getLineCount()) return;
    const position = {
      lineNumber,
      column: request.model.getLineFirstNonWhitespaceColumn(lineNumber) || 1,
    };
    pane.layout();
    pane.setPosition(position);
    pane.focus();
    pane.revealPositionInCenter(position);
    pane.render(true);
  }

  if (!enabled) return {};
  const title = tr("JPA の宣言", "JPA declarations");
  const normalized = query.trim().toLowerCase();
  const rows =
    state?.kind === "project"
      ? state.declarations.filter((row) =>
          [row.path, declarationTitle(row)].some((field) =>
            field.toLowerCase().includes(normalized),
          ),
        )
      : [];
  return {
    toolbar: (
      <button
        type="button"
        className={editorAction}
        title={title}
        aria-label={title}
        aria-expanded={visible}
        ref={opener}
        onClick={toggle}
      >
        <FileCode2
          size={14}
          aria-hidden="true"
          className="hidden @min-[700px]:inline"
        />
        <span className="@min-[700px]:hidden">JPA</span>
        <span className="hidden @min-[700px]:inline">{title}</span>
      </button>
    ),
    panel: visible && (
      <section
        aria-label={title}
        className={`${editorPanel} max-h-[55%]! focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-[#84ba96]`}
        tabIndex={-1}
        ref={panel}
      >
        <form
          className="mb-2 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void inspect(true);
          }}
        >
          {canInspectFile && (
            <button
              type="button"
              className={editorAction}
              onClick={() => void inspect(false)}
            >
              {tr("このファイル", "Current file")}
            </button>
          )}
          <label className="flex min-w-0 flex-col gap-1">
            {tr("対象ディレクトリ（任意）", "Directory (optional)")}
            <input
              className="w-48 max-w-full rounded border border-grove-line bg-[#111715] px-2 py-1 text-[#d6e0db]"
              value={directory}
              onChange={(event) => setDirectory(event.target.value)}
            />
          </label>
          <button className={editorAction} type="submit">
            {tr("作業ツリーを検索", "Search worktree")}
          </button>
        </form>
        {failure && (
          <p role="alert" className="mb-1 text-[#ffaaa2]">
            {failure}
          </p>
        )}
        {state.kind === "project" ? (
          <>
            <label className="mb-2 flex flex-wrap items-center gap-2">
              {tr("宣言を絞り込む", "Filter declarations")}
              <input
                className="w-48 max-w-full rounded border border-grove-line bg-[#111715] px-2 py-1 text-[#d6e0db]"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            {state.javaUnavailable && (
              <output className="block">
                {tr(
                  "Java を解析できませんでした。Java の宣言と候補を調べるには JDK 17 以降の java を確認して再検索してください。",
                  "Java inspection failed. Check Java from JDK 17 or later and search again for Java declarations and source candidates.",
                )}
              </output>
            )}
            {state.skipped > 0 && (
              <output className="block">
                {tr(
                  `構文エラー、読み込みエラー、またはサイズや件数の上限により ${state.skipped} ファイルをスキップしました。`,
                  `${state.skipped} files were skipped because of syntax errors, read failures, or size or declaration limits.`,
                )}
              </output>
            )}
            {rows.length > 0 ? (
              <ul className="list-none space-y-1 ps-0">
                {rows.map((declaration, index) => (
                  <li key={index}>
                    <button
                      type="button"
                      className={rowClass}
                      onClick={() => void goTo(declaration.line, declaration)}
                    >
                      <span className="block">
                        {declarationTitle(declaration)}
                      </span>
                      <span className="block text-[#9caea5]">
                        {declaration.path}
                      </span>
                    </button>
                    <JavaCandidates
                      declaration={declaration}
                      open={(location) => void goTo(location.line, location)}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <output className="block">
                {tr(
                  "該当する JPA の宣言がありません。",
                  "No matching JPA declarations.",
                )}
              </output>
            )}
          </>
        ) : state.kind === "declarations" && state.declarations.length > 0 ? (
          <ul className="list-none space-y-1 ps-0">
            {state.declarations.map((declaration, index) => (
              <li key={index}>
                <button
                  type="button"
                  className={rowClass}
                  onClick={() => void goTo(declaration.line)}
                >
                  {declarationTitle(declaration)}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          state.kind !== "idle" && (
            <output className="block">{message(state.kind)}</output>
          )
        )}
      </section>
    ),
  };
}

const rowClass = `${editorAction} block! h-auto! min-h-[25px] w-full min-w-0 py-0.5 text-left! whitespace-normal! wrap-anywhere`;

function JavaCandidates({
  declaration,
  open,
}: {
  declaration: JpaProjectDeclaration;
  open: (location: JpaProjectLocation) => void;
}) {
  if (!declaration.candidates.length) return null;
  return (
    <ul
      className="ms-2 list-none border-s border-solid border-grove-line ps-2"
      aria-label={tr("Java ソース候補", "Java source candidates")}
    >
      {declaration.candidates.map((candidate) => (
        <li key={`${candidate.path}:${candidate.line}`}>
          <button
            type="button"
            className={rowClass}
            onClick={() => open(candidate)}
          >
            {candidate.path}{" "}
            {tr(`（${candidate.line} 行）`, `(line ${candidate.line})`)}
          </button>
        </li>
      ))}
    </ul>
  );
}

function declarationTitle({
  line,
  kind,
  owner,
  member,
  name,
  metadataComplete,
}: JpaDeclaration) {
  const origin =
    kind === "Entity" || kind === "Table" || kind === "Column"
      ? `@${kind}`
      : `<${kind}>`;
  const label = member ? `${owner}.${member}` : owner;
  const position = tr(`（${line} 行）`, `(line ${line})`);
  return [
    origin,
    label,
    name,
    metadataComplete ? "metadata-complete" : "",
    position,
  ]
    .filter(Boolean)
    .join(" · ");
}

function message(kind: Exclude<State["kind"], "project" | "idle">) {
  switch (kind) {
    case "declarations":
      return tr(
        "このファイルに JPA の宣言が見つかりません。",
        "No JPA declarations found in this file.",
      );
    case "loading":
      return tr("JPA の宣言を解析しています…", "Inspecting JPA declarations…");
    case "syntax":
      return tr(
        "構文エラーを修正して開き直してください。",
        "Fix the syntax error and reopen the list.",
      );
    case "tooLarge":
      return tr(
        "512 KiB を超えるファイルは解析できません。",
        "Files over 512 KiB cannot be inspected.",
      );
    case "tooMany":
      return tr(
        "JPA の宣言が上限の 512 件を超えています。",
        "More than 512 JPA declarations were found.",
      );
    case "projectTooLarge":
      return tr(
        "対象ファイルが 1,024 件か合計 16 MiB を超えています。対象ディレクトリを指定してください。",
        "The search exceeds 1,024 files or 16 MiB. Specify a directory to narrow the search.",
      );
    case "projectMissingDirectory":
      return tr(
        "作業ツリー内に対象ディレクトリが見つかりません。",
        "The directory was not found in this worktree.",
      );
    case "projectTooMany":
      return tr(
        "JPA の宣言または Java ソース候補が上限を超えています。対象ディレクトリを指定してください。",
        "The search exceeded the declaration or Java source candidate limit. Specify a directory to narrow the search.",
      );
    case "busy":
      return tr(
        "JPA の解析が混み合っています。もう一度試してください。",
        "JPA inspection is busy. Try again.",
      );
    case "cancelled":
      return tr(
        "JPA の解析を取り消しました。",
        "JPA inspection was cancelled.",
      );
    case "failed":
      return tr(
        "解析できませんでした。対象ディレクトリか JDK 17 以降の java を確認してください。",
        "Inspection failed. Check the directory or make Java from JDK 17 or later available.",
      );
  }
}
