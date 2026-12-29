import { HqlDeclarationMatches } from "./HqlDeclarationMatches.tsx";
import { JakartaFindMatches } from "./JakartaFindMatches.tsx";
import { restoreFileActionFocus } from "./FileActionBar.tsx";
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
import type { RepositoryMethod } from "../../../src/modules/java/springRepositoryProperties.ts";
import type { JavaSourceSnapshot } from "../../../src/modules/java/jpaSources.ts";
import { call } from "../../shared/bridge.ts";
import { FileCode2 } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import type { OpenEditorLocation } from "./FileEditor.tsx";
import {
  editorAction,
  editorLocationRow,
  editorPanel,
} from "./editorStyles.ts";

const MAX_JPA_BUFFER_CODE_UNITS = 512 * 1024;

type Request = {
  model: editor.ITextModel;
  version: number;
  pending?: string;
  navigation?: AbortController;
  mode: "file" | "project" | "repository" | "jakartaFind" | "hql";
};
type State =
  | Awaited<ReturnType<typeof call<"jpaDeclarations">>>
  | Awaited<ReturnType<typeof call<"searchJpaDeclarations">>>
  | Awaited<ReturnType<typeof call<"searchJpaRepositoryProperties">>>
  | Awaited<ReturnType<typeof call<"searchJakartaFindFields">>>
  | Awaited<ReturnType<typeof call<"searchHqlDeclarations">>>
  | { kind: "idle" | "loading" | "failed" };

export function useJpaDeclarations(
  session: string,
  path: string,
  enabled: boolean,
  editing: RefObject<editor.IStandaloneCodeEditor | null>,
  openLocation: OpenEditorLocation,
  savedSource: string,
) {
  const [state, setState] = useState<State>();
  const [directory, setDirectory] = useState("");
  const [query, setQuery] = useState("");
  const [failure, setFailure] = useState("");
  const [openingScopedLink, setOpeningScopedLink] = useState(false);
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
    if (request?.navigation) setOpeningScopedLink(false);
    if (request?.pending)
      void call("cancelJpaInspection", request.pending).catch(() => {});
  }, []);

  const close = useCallback(
    (restoreFocus: boolean) => {
      cancel();
      setState(undefined);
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

  async function inspect(mode: Request["mode"]) {
    const model = editing.current?.getModel();
    if (!model) return;
    cancel();
    setFailure("");
    setQuery("");
    const request: Request = { model, version: model.getVersionId(), mode };
    current.current = request;
    const overLimit = model.getValueLength() > MAX_JPA_BUFFER_CODE_UNITS;
    if (overLimit && mode !== "project") {
      setState({ kind: "tooLarge" });
      return;
    }
    const pending = crypto.randomUUID();
    request.pending = pending;
    setState({ kind: "loading" });
    try {
      const scope = directory.replace(/([^/])\/+$/, "$1") || undefined;
      let result;
      if (mode === "repository" || mode === "jakartaFind" || mode === "hql") {
        const buffer = model.getValue(undefined, true);
        // Monaco normalizes mixed line endings, but navigation checks the saved bytes.
        const matchesSaved =
          buffer === savedSource ||
          buffer === savedSource.replace(/\r\n?|\n/g, model.getEOL());
        const source = matchesSaved ? savedSource : buffer;
        if (mode === "repository") {
          result = await call(
            "searchJpaRepositoryProperties",
            session,
            pending,
            {
              path,
              source,
              directory: scope,
            },
          );
        } else {
          const operation =
            mode === "hql"
              ? "searchHqlDeclarations"
              : "searchJakartaFindFields";
          result = await call(operation, session, pending, { path, source });
        }
      } else if (mode === "project") {
        result = await call("searchJpaDeclarations", session, pending, {
          path,
          source: canInspectFile && !overLimit ? model.getValue() : undefined,
          directory: scope,
        });
      } else {
        result = await call(
          "jpaDeclarations",
          pending,
          model.getValue(),
          fileName,
        );
      }
      if (stillCurrent(request)) setState(result);
    } catch {
      if (stillCurrent(request)) setState({ kind: "failed" });
    } finally {
      request.pending = undefined;
    }
  }

  function toggle() {
    if (visible) close(true);
    else if (canInspectFile) void inspect("file");
    else setState({ kind: "idle" });
  }

  async function goTo(
    lineNumber: number,
    location?: JpaProjectLocation,
    javaSnapshot?: JavaSourceSnapshot,
  ) {
    const request = current.current;
    const pane = editing.current;
    if (!request || !pane || !stillCurrent(request)) return;
    if (javaSnapshot && request.navigation) return;
    request.navigation?.abort();
    setFailure("");
    if (location && (location.path !== path || javaSnapshot)) {
      const controller = new AbortController();
      request.navigation = controller;
      if (javaSnapshot) setOpeningScopedLink(true);
      try {
        await openLocation(
          {
            session,
            path: location.path,
            line: location.line,
            version: location.version,
            ...(javaSnapshot ? { javaSnapshot } : {}),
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
      } finally {
        if (request.navigation === controller) request.navigation = undefined;
        if (javaSnapshot && current.current === request)
          setOpeningScopedLink(false);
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
        <span data-file-action-abbreviation className="@min-[700px]:hidden">
          JPA
        </span>
        <span data-file-action-label className="hidden @min-[700px]:inline">
          {title}
        </span>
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
            void inspect("project");
          }}
        >
          {canInspectFile && (
            <button
              type="button"
              className={editorAction}
              onClick={() => void inspect("file")}
            >
              {tr("このファイル", "Current file")}
            </button>
          )}
          <label className="flex min-w-0 flex-col gap-1">
            {tr("対象ディレクトリ（任意）", "Directory (optional)")}
            <input
              className="w-48 max-w-full rounded border border-grove-line bg-[#111715] px-2 py-1 text-[#d6e0db]"
              value={directory}
              onChange={(event) => {
                setDirectory(event.target.value);
                if (current.current?.mode === "repository") {
                  cancel();
                  setState({ kind: "idle" });
                  setFailure("");
                }
              }}
            />
          </label>
          <button className={editorAction} type="submit">
            {tr("作業ツリーを検索", "Search worktree")}
          </button>
          {canInspectFile && /\.java$/i.test(fileName) && (
            <button
              type="button"
              className={editorAction}
              onClick={() => void inspect("repository")}
            >
              {tr(
                "派生クエリのプロパティを調べる",
                "Find derived query properties",
              )}
            </button>
          )}
          {canInspectFile && fileName.endsWith(".java") && (
            <button
              type="button"
              className={editorAction}
              onClick={() => void inspect("hql")}
            >
              {tr(
                "名前付き HQL の宣言先を調べる",
                "Find named HQL declarations",
              )}
            </button>
          )}
          {canInspectFile && fileName.endsWith(".java") && (
            <button
              type="button"
              className={editorAction}
              onClick={() => void inspect("jakartaFind")}
            >
              {tr(
                "Jakarta Data の @Find 引数を調べる",
                "Inspect Jakarta Data @Find parameters",
              )}
            </button>
          )}
        </form>
        {failure && (
          <p role="alert" className="mb-1 text-[#ffaaa2]">
            {failure}
          </p>
        )}
        {state.kind === "hql" ? (
          <HqlDeclarationMatches
            queries={state.queries}
            busy={openingScopedLink}
            open={(declaration) =>
              void goTo(declaration.line, declaration, state.snapshot)
            }
          />
        ) : state.kind === "jakartaFind" ? (
          <JakartaFindMatches
            matches={state.matches}
            busy={openingScopedLink}
            open={(field) => void goTo(field.line, field, state.snapshot)}
          />
        ) : state.kind === "repository" ? (
          <RepositoryMethods
            methods={state.methods}
            busy={openingScopedLink}
            open={(property) =>
              void goTo(property.line, property, state.snapshot)
            }
          />
        ) : state.kind === "project" ? (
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
                      className={editorLocationRow}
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
                  className={editorLocationRow}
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

function RepositoryMethods({
  methods,
  busy,
  open,
}: {
  methods: RepositoryMethod[];
  busy: boolean;
  open: (location: JpaProjectLocation) => void;
}) {
  if (methods.length === 0)
    return (
      <output className="block">
        {tr(
          "宣言元を特定できる派生クエリのプロパティがありません。",
          "No derived query properties could be resolved to a declaration.",
        )}
      </output>
    );
  return (
    <ul className="list-none space-y-2 ps-0">
      {methods.map((method, index) => (
        <li key={index}>
          <span className="block wrap-anywhere text-[#d6e0db]">
            {method.name} {tr(`（${method.line} 行）`, `(line ${method.line})`)}
          </span>
          <ul className="ms-2 list-none border-s border-solid border-grove-line ps-2">
            {method.properties.map((property, index) => (
              <li key={index}>
                <button
                  type="button"
                  className={`${editorLocationRow} aria-disabled:opacity-50`}
                  aria-disabled={busy}
                  onClick={() => open(property)}
                >
                  {`${property.name} · ${property.path}${tr(`（${property.line} 行）`, ` (line ${property.line})`)}`}
                </button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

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
            className={editorLocationRow}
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

function message(
  kind: Exclude<
    State["kind"],
    "project" | "repository" | "jakartaFind" | "hql" | "idle"
  >,
) {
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
    case "hqlScopeTooLarge":
    case "jakartaFindTooLarge":
      return tr(
        "同じモジュールの Java ファイルが 1,024 件、または合計 16 MiB を超えています。",
        "Java files in this module exceed 1,024 files or 16 MiB.",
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
    case "hqlUnknownEntityName":
      return tr(
        "@Entity の name を確認できません。同じモジュールの src/main/java で名前の定義を確認して再検索してください。",
        "Could not resolve an @Entity name. Check its definition in this module’s src/main/java, then search again.",
      );
    case "hqlIncomplete":
    case "jakartaFindIncomplete":
      return tr(
        "同じモジュールに解析できない Java ファイルがあります。構文やファイルサイズを確認して再検索してください。",
        "Some Java files in this module could not be inspected. Check their syntax and size, then search again.",
      );
    case "repositoryIncomplete":
      return tr(
        "解析できない Java ファイルがあります。構文やファイルサイズを確認するか、対象ディレクトリを絞ってください。",
        "Some Java files could not be inspected. Check their syntax and size, or narrow the directory.",
      );
    case "hqlOutsideRoot":
      return tr(
        "モジュールの src/main/java にある Java ファイルを開いてください。",
        "Open a Java file in the module’s src/main/java.",
      );
    case "jakartaFindOutsideRoot":
      return tr(
        "モジュールの src/main/java にある Jakarta Data リポジトリーを開いてください。",
        "Open a Jakarta Data repository in the module’s src/main/java.",
      );
    case "unresolved":
      return tr(
        "Java の型や宣言を一意に特定できませんでした。同名の型や構文を確認して再検索してください。",
        "Java types or declarations could not be resolved unambiguously. Check for duplicate types and source errors, then search again.",
      );
    case "repositoryOutsideDirectory":
      return tr(
        "開いている Java ファイルを含むディレクトリを指定してください。",
        "Specify a directory that contains the open Java file.",
      );
    case "hqlTooMany":
      return tr(
        "名前付き HQL はクエリと宣言先のリンクをそれぞれ 512 件まで調べられます。",
        "Named HQL inspection supports up to 512 queries and up to 512 declaration links.",
      );
    case "jakartaFindTooMany":
      return tr(
        "Jakarta Data の @Find から開ける候補が上限の 512 件を超えています。",
        "More than 512 Jakarta Data @Find field candidates were found.",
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
